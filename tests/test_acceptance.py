"""Current-schema replacements for the original SQL acceptance boundaries."""

from decimal import Decimal
import json
import re
import uuid

import mysql_test_support as support
from actor_test_support import RegisteredActorMixin


class CurrentAcceptanceTests(RegisteredActorMixin, support.DisposableMySQLTestCase):
    def appointment(self, day=200, clock='08:00:00', vehicle=5, technician=1, duration=60, error=None):
        return self.actor('sa_amy', f"CALL sp_CreateServiceAppointment(1,{vehicle},{technician},NULL,"
            f"TIMESTAMP(CURDATE()+INTERVAL {day} DAY,'{clock}'),'Acceptance appointment',{duration});", error)

    def repair(self, day=200, vehicle=5, progress=True):
        appointment = int(self.appointment(day=day, vehicle=vehicle))
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Checked In', None)
        if progress:
            self.invoke('sp_SetServiceAppointmentStatus', appointment, 'In Progress', None)
        repair = int(self.invoke('sp_CreateRepair', appointment, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Diagnostic', 'Acceptance repair', 1))
        self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben')
        return appointment, repair

    def report(self, number, prefix='', vehicle=None):
        # Exercise the authoritative report SQL, varying only its documented
        # selected date/vehicle inputs for an independently constructed fixture.
        source = (self.fixture / 'sql/03_views_reports.sql').read_text()
        section = re.search(rf'^-- RQ-{number:02d}:.*?(?=^-- RQ-\d\d:|\Z)', source, re.MULTILINE | re.DOTALL)[0]
        query = re.search(r'^SELECT\b[\s\S]*?;', section, re.MULTILINE)[0]
        if vehicle is not None:
            self.assertEqual(query.count('WHERE VehicleID = 1'), 1)
            query = query.replace('WHERE VehicleID = 1', f'WHERE VehicleID = {vehicle}')
        return [row.split('\t') for row in self.actor('mgr_mike', prefix + query).splitlines()]

    def test_daily_appointment_report_uses_the_selected_day(self):
        first = int(self.appointment())
        second = int(self.appointment(clock='10:00:00'))
        self.appointment(day=201)
        rows = self.report(1, prefix='SET @ReportDate=CURDATE()+INTERVAL 200 DAY;')
        self.assertEqual([int(row[0]) for row in rows], [first, second])

    def test_vehicle_history_and_common_repair_reports_exclude_uncompleted_repairs(self):
        before = {row[0]: int(row[1]) for row in self.report(3)}
        vehicle = int(self.invoke('sp_CreateVehicle', 1, uuid.uuid4().hex[:17].upper(), 'Report make', 'Report model', 2026))
        _, completed = self.repair(vehicle=vehicle)
        self.actor('tech_ben', f'CALL sp_CompleteRepair({completed},1,NULL,NULL);')
        _, unfinished = self.repair(day=201, vehicle=vehicle)
        rows = self.report(2, vehicle=vehicle)
        self.assertEqual({int(row[4]) for row in rows}, {completed})
        self.assertNotIn(unfinished, {int(row[4]) for row in rows})
        after = {row[0]: int(row[1]) for row in self.report(3)}
        self.assertEqual(after['Diagnostic'], before.get('Diagnostic', 0) + 1)

    def test_workload_report_counts_active_work_and_keeps_idle_technicians(self):
        busy = int(self.invoke('sp_CreateTechnician', 'Acceptance busy', None, None, 1, user='mgr_mike'))
        idle = int(self.invoke('sp_CreateTechnician', 'Acceptance idle', None, None, 1, user='mgr_mike'))
        self.appointment(technician=busy)
        self.appointment(clock='10:00:00', vehicle=1, technician=busy)
        rows = {int(row[0]): int(row[2]) for row in self.report(5)}
        self.assertEqual(rows[busy], 2)
        self.assertEqual(rows[idle], 0)
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM vw_TechnicianWorkload WHERE TechnicianID={idle} AND AppointmentID IS NULL;'), '1')

    def test_low_inventory_report_uses_the_strict_minimum_boundary(self):
        part = int(self.invoke('sp_CreatePart', 'ACCEPT-'+uuid.uuid4().hex[:10], 'Threshold part', 1, 2, 5, 1, 4, user='mgr_mike'))
        self.assertIn(part, {int(row[0]) for row in self.report(4)})
        self.invoke('sp_AdjustPartInventory', part, 5, 'At minimum', user='mgr_mike')
        self.assertNotIn(part, {int(row[0]) for row in self.report(4)})

    def test_revenue_report_uses_captured_prices_after_current_prices_change(self):
        part = int(self.invoke('sp_CreatePart', 'ACCEPT-'+uuid.uuid4().hex[:10], 'Revenue part', 4, 10, 1, 1, 10, user='mgr_mike'))
        _, repair = self.repair()
        self.actor('tech_ben', f'CALL sp_CompleteRepair({repair},1,NULL,\'[{json.dumps({"partId": part, "qty": 2})}]\');')
        self.invoke('sp_UpdatePart', part, self.value(f'SELECT PartNumber FROM Part WHERE PartID={part};'),
                    'Revenue part', 9, 99, 1, 1, user='mgr_mike')
        row = next(row for row in self.report(6) if int(row[0]) == part)
        self.assertEqual(int(row[3]), 2)
        self.assertEqual(Decimal(row[4]), Decimal('20.00'))

    def test_appointment_duration_boundaries_preserve_success_and_rejection(self):
        for duration, day in [(0, 200), (1441, 202)]:
            with self.subTest(duration=duration):
                before = self.application_snapshot()
                self.appointment(day=day, duration=duration, error='VSM_INVALID_APPOINTMENT')
                self.assert_only_rejection_added(before)
        for duration, day in [(1, 204), (1440, 206)]:
            with self.subTest(duration=duration):
                appointment = int(self.appointment(day=day, duration=duration))
                self.assertEqual(self.value(f'SELECT EstimatedDuration,Status FROM ServiceAppointment WHERE AppointmentID={appointment};'), f'{duration}\tScheduled')

    def test_vehicle_technician_overlap_and_exact_back_to_back_boundary(self):
        first = int(self.appointment())
        self.assertEqual(self.value(f'SELECT VehicleID,TechnicianID,CreatedByUserID,Status FROM ServiceAppointment WHERE AppointmentID={first};'), '5\t1\t2\tScheduled')
        for vehicle, technician, clock in [(5, 2, '08:30:00'), (1, 1, '08:30:00'), (5, 1, '08:59:00')]:
            with self.subTest(vehicle=vehicle, technician=technician, clock=clock):
                before = self.application_snapshot()
                self.appointment(vehicle=vehicle, technician=technician, clock=clock, error='VSM_SCHEDULE_CONFLICT')
                self.assert_only_rejection_added(before)
        second = int(self.appointment(clock='09:00:00'))
        self.assertEqual(self.value(f'SELECT Status FROM ServiceAppointment WHERE AppointmentID={second};'), 'Scheduled')
        self.actor('sa_amy', "CALL sp_CreateServiceAppointment(4,5,1,NULL,CURDATE()+INTERVAL 210 DAY,'Wrong owner',60);", 'VSM_INVALID_APPOINTMENT')

    def test_provenance_and_financial_constraints_survive_accidental_grants(self):
        customer = int(self.invoke('sp_CreateCustomer', 'Acceptance customer', None, None))
        vehicle = int(self.invoke('sp_CreateVehicle', customer, uuid.uuid4().hex[:17].upper(), 'Make', 'Model', 2026))
        self.assertEqual(self.value(f'SELECT CustomerID FROM Vehicle WHERE VehicleID={vehicle};'), str(customer))
        appointment = int(self.appointment())
        before = self.application_snapshot()
        with self.temporary_grants('sa_amy', 'ServiceAppointment', 'UPDATE'):
            for assignment in ('VehicleID=1', f'AppointmentID={appointment+10000}', 'CreatedByUserID=1'):
                with self.subTest(assignment=assignment):
                    self.actor('sa_amy', f'UPDATE ServiceAppointment SET {assignment} WHERE AppointmentID={appointment};', 'VSM_PROVENANCE_IMMUTABLE')
        with self.temporary_grants('sa_amy', 'InvoiceLineItem', 'INSERT'):
            self.actor('sa_amy', "INSERT INTO InvoiceLineItem (InvoiceID,Description,Quantity,UnitPrice,LineTotal) "
                       "VALUES (3,'Invalid line',2,10,25);", 'chk_InvoiceLineItem_LineTotal')
        self.assertEqual(self.application_snapshot(), before)
        self.invoke('sp_CreateVehicle', 999999, uuid.uuid4().hex[:17].upper(), 'Make', 'Model', 2026, error='ERROR 1452')
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Invalid status', None, error='VSM_INVALID_INDICATOR')

    def test_finalized_invoice_and_append_only_audit_guards_survive_direct_grants(self):
        before = self.application_snapshot()
        with self.temporary_grants('sa_amy', 'Invoice', 'DELETE'):
            self.actor('sa_amy', 'DELETE FROM Invoice WHERE InvoiceID=1;', 'VSM_FINAL_STATE_IMMUTABLE')
        estimate = int(self.value("SELECT MIN(EstimateID) FROM RepairEstimate WHERE Status='Finalized';"))
        with self.temporary_grants('mgr_mike', 'RepairEstimate', 'UPDATE'):
            self.actor('mgr_mike', f'UPDATE RepairEstimate SET TotalAmount=TotalAmount+1 WHERE EstimateID={estimate};', 'VSM_FINAL_STATE_IMMUTABLE')
        with self.temporary_grants('mgr_mike', 'AuditLog', 'UPDATE', 'DELETE'):
            self.actor('mgr_mike', "UPDATE AuditLog SET Action='Tampered' WHERE AuditLogID=1;", 'VSM_AUDIT_IMMUTABLE')
            self.actor('mgr_mike', 'DELETE FROM AuditLog WHERE AuditLogID=1;', 'VSM_AUDIT_IMMUTABLE')
        self.assertEqual(self.application_snapshot(), before)

    def test_two_part_completion_preserves_usage_prices_audit_and_shared_context(self):
        appointment, repair = self.repair()
        stock = {int(row.split('\t')[0]): int(row.split('\t')[1]) for row in
                 self.value('SELECT PartID,QuantityOnHand FROM Part WHERE PartID IN (1,2);').splitlines()}
        boundary = int(self.value('SELECT MAX(AuditLogID) FROM AuditLog;'))
        self.actor('tech_ben', f'CALL sp_CompleteRepair({repair},1,NULL,\'[{json.dumps({"partId": 1, "qty": 1})},{json.dumps({"partId": 2, "qty": 2})}]\');')
        self.assertEqual(self.value(f'SELECT Status,CompletedByTechnicianID FROM Repair WHERE RepairID={repair};'), 'Completed\t1')
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM PartsUsage WHERE RepairID={repair};'), '2')
        for part, quantity in [(1, 1), (2, 2)]:
            self.assertEqual(self.value(f'SELECT QuantityOnHand FROM Part WHERE PartID={part};'), str(stock[part]-quantity))
            self.assertEqual(self.value(f'SELECT QuantityUsed,UnitSellingPriceAtTimeOfUse=p.UnitSellingPrice,UnitCostAtTimeOfUse=p.UnitCost '
                f'FROM PartsUsage u JOIN Part p ON p.PartID=u.PartID WHERE u.RepairID={repair} AND u.PartID={part};'), f'{quantity}\t1\t1')
        self.assertEqual(self.value(f'SELECT COUNT(*),COUNT(DISTINCT ContextID),SUM(ContextID IS NULL),MIN(UserID),MIN(SessionAccount) '
                                   f'FROM AuditLog WHERE AuditLogID>{boundary};'), '5\t1\t0\t3\ttech_ben@localhost')
        before = self.application_snapshot()
        self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben', error='VSM_FINAL_STATE_IMMUTABLE')
        self.assert_only_rejection_added(before)
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Completed', None)
        before = self.application_snapshot()
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Scheduled', None, error='VSM_FINAL_STATE_IMMUTABLE')
        self.assert_only_rejection_added(before)

    def test_completion_accepts_exact_available_stock_and_leaves_zero(self):
        _, repair = self.repair()
        quantity = int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'))
        self.assertGreater(quantity, 0)
        self.actor('tech_ben', f'CALL sp_CompleteRepair({repair},1,NULL,\'[{json.dumps({"partId": 1, "qty": quantity})}]\');')
        self.assertEqual(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'), '0')
        self.assertEqual(self.value(f'SELECT QuantityUsed FROM PartsUsage WHERE RepairID={repair} AND PartID=1;'), str(quantity))
        self.assertEqual(self.value(f'SELECT Status FROM Repair WHERE RepairID={repair};'), 'Completed')

    def test_completion_rejections_keep_inventory_history_and_audit_atomic(self):
        _, repair = self.repair()
        cases = [([{'partId': 1, 'qty': 0}], 'VSM_INVALID_PART_ITEM'),
                 ([{'partId': 1, 'qty': -1}, {'partId': 1, 'qty': 2}], 'VSM_INVALID_PART_ITEM'),
                 ([{'partId': 1, 'qty': 999999}], 'VSM_INSUFFICIENT_STOCK'),
                 ([{'partId': 1, 'qty': 1}, {'partId': 3, 'qty': 999999}], 'VSM_INSUFFICIENT_STOCK')]
        for parts, identifier in cases:
            with self.subTest(parts=parts):
                before = self.application_snapshot()
                self.actor('tech_ben', f'CALL sp_CompleteRepair({repair},1,NULL,{support.accounts.literal(json.dumps(parts))});', identifier)
                self.assert_only_rejection_added(before)
                self.assertEqual(self.value("SELECT AffectedEntity,AffectedRecordID,UserID,SessionAccount,ContextID IS NOT NULL,ApplicationErrorID "
                    "FROM AuditLog WHERE Action='Rejected' ORDER BY AuditLogID DESC LIMIT 1;"),
                    f'Repair\t{repair}\t3\ttech_ben@localhost\t1\t{identifier}')

    def test_parent_workflow_blocks_open_repair_closure_and_premature_completion(self):
        appointment, repair = self.repair()
        with self.temporary_grants('tech_ben', 'Repair', 'SELECT', 'UPDATE'):
            self.actor('tech_ben', f"UPDATE Repair SET Status='Completed' WHERE RepairID={repair};", 'VSM_COMPLETION_ENTRY_REQUIRED')
        before = self.application_snapshot()
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Completed', None, error='VSM_RELATED_STATE_CONFLICT')
        self.assert_only_rejection_added(before)
        _, checked_in_repair = self.repair(day=202, progress=False)
        before = self.application_snapshot()
        self.actor('tech_ben', f'CALL sp_CompleteRepair({checked_in_repair},1,NULL,NULL);', 'VSM_RELATED_STATE_CONFLICT')
        self.assert_only_rejection_added(before)

    def test_reschedule_audit_records_identity_and_direct_context_boundary(self):
        appointment = int(self.appointment())
        when = self.value('SELECT TIMESTAMP(CURDATE()+INTERVAL 202 DAY,\'08:00:00\');')
        self.invoke('sp_UpdateServiceAppointment', appointment, 1, when, 'Rescheduled acceptance', 60)
        self.assertEqual(self.value("SELECT UserID,SessionAccount,ContextID IS NOT NULL FROM AuditLog "
            f"WHERE Action='Reschedule' AND AffectedRecordID={appointment} ORDER BY AuditLogID DESC LIMIT 1;"), '2\tsa_amy@localhost\t1')
        boundary = int(self.value('SELECT MAX(AuditLogID) FROM AuditLog;'))
        with self.temporary_grants('sa_amy', 'ServiceAppointment', 'UPDATE'):
            self.actor('sa_amy', f'UPDATE ServiceAppointment SET AppointmentDateTime=AppointmentDateTime+INTERVAL 1 DAY WHERE AppointmentID={appointment};')
        self.assertEqual(self.value(f'SELECT COUNT(*),SUM(ContextID IS NULL) FROM AuditLog WHERE AuditLogID>{boundary} '
                                   "AND Action='Reschedule';"), '1\t1')

    def test_invoice_noops_and_draft_line_edits_keep_the_audit_contract(self):
        before = self.application_snapshot()
        self.actor('sa_amy', 'SELECT InvoiceDate,TotalAmount INTO @invoice_date,@total FROM Invoice WHERE InvoiceID=3; '
                   'CALL sp_UpdateInvoice(3,@invoice_date,@total,NULL);')
        self.assertEqual(self.application_snapshot(), before)
        line = int(self.value('SELECT MIN(InvoiceLineItemID) FROM InvoiceLineItem WHERE InvoiceID=3;'))
        boundary = int(self.value('SELECT MAX(AuditLogID) FROM AuditLog;'))
        self.invoke('sp_UpdateInvoiceLineItem', line, 'Acceptance line', 2, 85)
        self.assertEqual(self.value(f'SELECT LineTotal FROM InvoiceLineItem WHERE InvoiceLineItemID={line};'), '170.00')
        self.assertEqual(self.value(f"SELECT COUNT(*) FROM AuditLog WHERE AuditLogID>{boundary} AND Action='Update' "
                                   f"AND AffectedEntity='InvoiceLineItem' AND AffectedRecordID={line} "
                                   "AND UserID=2 AND SessionAccount='sa_amy@localhost' AND ContextID IS NOT NULL;"), '1')

    def test_inventory_adjustment_requires_and_records_the_reason(self):
        quantity = int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=1;'))
        before = self.application_snapshot()
        self.invoke('sp_AdjustPartInventory', 1, quantity+5, None, user='mgr_mike', error='VSM_INVENTORY_REASON_REQUIRED')
        self.assert_only_rejection_added(before)
        boundary = int(self.value('SELECT MAX(AuditLogID) FROM AuditLog;'))
        self.invoke('sp_AdjustPartInventory', 1, quantity+5, 'Acceptance cycle count', user='mgr_mike')
        row = json.loads(self.value("SELECT JSON_ARRAY(PreviousValue,NewValue) FROM AuditLog "
                                   f"WHERE AuditLogID>{boundary} AND Action='Inventory Adjustment' AND AffectedRecordID=1;"))
        self.assertEqual(row[0]['QuantityOnHand'], quantity)
        self.assertEqual(row[1]['QuantityOnHand'], quantity+5)
        self.assertEqual(row[1]['Reason'], 'Acceptance cycle count')

    def test_filtered_technician_reads_include_only_assigned_work(self):
        own_appointment, own_repair = self.repair()
        other_appointment = int(self.appointment(day=202, technician=2))
        self.invoke('sp_SetServiceAppointmentStatus', other_appointment, 'Checked In', None)
        other_repair = int(self.invoke('sp_CreateRepair', other_appointment, self.value('SELECT UTC_TIMESTAMP();'),
                                      'Diagnostic', 'Other technician', 1))
        appointments = set(map(int, self.actor('tech_ben', 'SELECT AppointmentID FROM vw_MyAppointments;').splitlines()))
        repairs = set(map(int, self.actor('tech_ben', 'SELECT RepairID FROM vw_MyRepairs;').splitlines()))
        self.assertIn(own_appointment, appointments)
        self.assertNotIn(other_appointment, appointments)
        self.assertIn(own_repair, repairs)
        self.assertNotIn(other_repair, repairs)
        self.actor('tech_ben', 'SELECT * FROM ServiceAppointment;', 'ERROR 1142')
        self.actor('tech_ben', 'SELECT * FROM Repair;', 'ERROR 1142')

    def test_second_assigned_technician_completes_repair_with_own_attribution(self):
        self.admin_sql("CREATE USER 'tech_carla'@'localhost' IDENTIFIED BY 'Carla#2026'; "
                       "GRANT 'role_technician' TO 'tech_carla'@'localhost'; "
                       "SET DEFAULT ROLE 'role_technician' TO 'tech_carla'@'localhost';")
        self.addCleanup(lambda: self.admin_sql("DROP USER 'tech_carla'@'localhost';"))
        appointment = int(self.appointment(technician=2))
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'Checked In', None)
        self.invoke('sp_SetServiceAppointmentStatus', appointment, 'In Progress', None)
        repair = int(self.invoke('sp_CreateRepair', appointment, self.value('SELECT UTC_TIMESTAMP();'),
                                 'Filter Replacement', 'Assigned to Carla', 1))
        quantity = int(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=4;'))
        self.assertGreater(quantity, 0)
        self.account_sql('tech_carla', 'Carla#2026', f'USE `{self.database}`; '
            f"CALL sp_SetRepairStatus({repair},'In Progress',NULL); "
            f'CALL sp_CompleteRepair({repair},2,NULL,\'[{json.dumps({"partId": 4, "qty": 1})}]\');')
        self.assertEqual(self.value(f'SELECT Status,CompletedByTechnicianID FROM Repair WHERE RepairID={repair};'), 'Completed\t2')
        self.assertEqual(self.value('SELECT QuantityOnHand FROM Part WHERE PartID=4;'), str(quantity-1))
        self.assertEqual(self.value(f'SELECT RecordedByUserID,QuantityUsed FROM PartsUsage WHERE RepairID={repair};'), '4\t1')
        self.assertEqual(self.value(f'SELECT HistoryUserID,HistorySessionAccount FROM RepairHistory WHERE RepairID={repair} AND HistoryIsCurrent=1;'), '4\ttech_carla@localhost')

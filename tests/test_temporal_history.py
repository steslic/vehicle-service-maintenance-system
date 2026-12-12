"""Temporal history and audit readers on the current procedure-only schema."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
import subprocess
import threading

import mysql_test_support as support
from actor_test_support import RegisteredActorMixin
from temporal_contract import TABLES


class TemporalHistoryTests(RegisteredActorMixin, support.DisposableMySQLTestCase):
    def customer(self):
        return int(self.invoke('sp_CreateCustomer', 'Temporal Customer', None, None))

    def test_every_business_and_durable_metadata_table_has_a_mirrored_snapshot(self):
        self.assertEqual(len(TABLES), 17)
        for table, keys, _, _ in TABLES:
            with self.subTest(table=table):
                self.assertEqual(self.value(f'SELECT COUNT(*) FROM `{table}`;'),
                                 self.value(f'SELECT COUNT(*) FROM `{table}History` WHERE HistoryIsCurrent = 1;'))
                self.assertEqual(self.value(f"SELECT COUNT(*) FROM `{table}History` WHERE HistoryOrigin <> 'Snapshot' "
                    'OR HistoryVersion<>1 OR HistoryValidFrom IS NOT NULL OR HistoryValidTo IS NOT NULL '
                    'OR HistoryUserID IS NOT NULL OR HistorySessionAccount IS NOT NULL '
                    'OR HistoryContextID IS NOT NULL OR HistoryStartEventID IS NOT NULL;'), '0')
                actual_columns = self.value("SELECT COLUMN_NAME FROM information_schema.COLUMNS "
                    f"WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '{table}' ORDER BY ORDINAL_POSITION;").splitlines()
                for column in actual_columns:
                    self.assertEqual(self.value("SELECT CONCAT(COUNT(*), ':', COUNT(DISTINCT CONCAT(COLUMN_TYPE, ':', COALESCE(COLLATION_NAME, '')))) "
                        "FROM information_schema.COLUMNS "
                        f"WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('{table}', '{table}History') "
                        f"AND COLUMN_NAME = '{column}';"), '2:1')
                projection = 'JSON_OBJECT(' + ', '.join(f"'{c}', `{c}`" for c in actual_columns) + ')'
                order = ', '.join(f'`{c}`' for c in keys.split())
                self.assertEqual(self.value(f'SELECT {projection} FROM `{table}` ORDER BY {order};').splitlines(),
                                 self.value(f'SELECT {projection} FROM `{table}History` WHERE HistoryIsCurrent = 1 ORDER BY {order};').splitlines())
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalEvent;'), '0')
        self.assertEqual(self.value("SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS "
                                   "WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME LIKE '%History';"), '0')

    def test_insert_uses_verified_person_session_and_real_utc_clock(self):
        customer = int(self.actor('sa_amy', "SET timestamp=946684800; SET time_zone='+12:00'; "
            "SET @context_id='forged'; CALL sp_CreateCustomer('Temporal Customer',NULL,NULL,NULL);"))
        self.assertEqual(self.value("SELECT CONCAT(HistoryVersion, ':', HistoryUserID, ':', HistorySessionAccount) "
                                    f"FROM CustomerHistory WHERE CustomerID={customer};"), '1:2:sa_amy@localhost')
        self.assertEqual(self.value("SELECT ABS(TIMESTAMPDIFF(SECOND, HistoryValidFrom, UTC_TIMESTAMP())) < 10 "
            "AND HistoryContextID IS NOT NULL AND HistoryContextID <> 'forged' "
            f"FROM CustomerHistory WHERE CustomerID={customer};"), '1')
        self.assertEqual(self.value("SELECT COUNT(*) FROM CustomerHistory h JOIN TemporalEvent e "
            "ON e.EventID=h.HistoryStartEventID "
            f"WHERE h.CustomerID={customer} AND h.HistoryContextID=e.ContextID "
            "AND e.ResponsibleUserID=2 AND e.SessionAccount='sa_amy@localhost';"), '1')
        # Master data is captured temporally, without duplicate generic success rows.
        self.assertEqual(self.value("SELECT COUNT(*) FROM AuditLog WHERE AffectedEntity='Customer' "
                                    f"AND AffectedRecordID={customer};"), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')

    def test_successive_updates_close_versions_without_gaps_and_capture_case_changes(self):
        customer = self.customer()
        self.invoke('sp_UpdateCustomer', customer, 'temporal customer', '123', None)
        self.invoke('sp_UpdateCustomer', customer, 'temporal customer', None, 'new@example.invalid')
        rows = self.value("SELECT HistoryVersion, COALESCE(HistoryValidTo, 'current'), Name FROM CustomerHistory "
                          f"WHERE CustomerID={customer} ORDER BY HistoryVersion;").splitlines()
        self.assertEqual([row.split('\t')[0] for row in rows], ['1', '2', '3'])
        self.assertEqual([row.split('\t')[2] for row in rows], ['Temporal Customer', 'temporal customer', 'temporal customer'])
        self.assertEqual(self.value("SELECT COUNT(*) FROM CustomerHistory a JOIN CustomerHistory b "
            "ON b.CustomerID=a.CustomerID AND b.HistoryVersion=a.HistoryVersion+1 "
            f"WHERE a.CustomerID={customer} AND a.HistoryValidTo=b.HistoryValidFrom "
            "AND a.HistoryValidFrom<a.HistoryValidTo;"), '2')
        attrs = self.value("SELECT ChangedAttributes FROM TemporalEvent WHERE EntityType='Customer' "
                           "AND OperationType='Update' ORDER BY EventID;").splitlines()
        self.assertEqual([json.loads(row) for row in attrs], [['Name', 'Phone'], ['Phone', 'Email']])
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM CustomerHistory WHERE CustomerID={customer} AND HistoryIsCurrent=1;'), '1')

    def test_noop_updates_create_neither_versions_nor_events(self):
        customer = self.customer()
        before = self.application_snapshot()
        self.invoke('sp_UpdateCustomer', customer, 'Temporal Customer', None, None)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM CustomerHistory WHERE CustomerID={customer};'), '1')

    def test_delete_closes_and_retains_row_with_verified_deletion_attribution(self):
        line = int(self.invoke('sp_CreateInvoiceLineItem', 3, 'Disposable line', 1, 12).split('\t')[-1])
        self.invoke('sp_DeleteInvoiceLineItem', line)
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM InvoiceLineItem WHERE InvoiceLineItemID={line};'), '0')
        self.assertEqual(self.value("SELECT CONCAT(Description, ':', HistoryCloseOperation, ':', HistoryClosedByUserID, ':', HistoryClosedBySession) "
                                    f"FROM InvoiceLineItemHistory WHERE InvoiceLineItemID={line};"),
                         'Disposable line:Delete:2:sa_amy@localhost')
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM InvoiceLineItemHistory WHERE InvoiceLineItemID={line} AND HistoryIsCurrent=1;'), '0')
        row = json.loads(self.value("SELECT JSON_ARRAY(PreviousValue, NewValue) FROM vw_AuditTrail "
                                    "WHERE EntityType='InvoiceLineItem' AND OperationType='Delete' ORDER BY EventID DESC LIMIT 1;"))
        self.assertEqual(row[0]['Description'], 'Disposable line')
        self.assertIsNone(row[1])
        self.assertEqual(self.value("SELECT COUNT(*) FROM InvoiceLineItemHistory h JOIN TemporalEvent e "
            f"ON h.HistoryEndEventID=e.EventID WHERE h.InvoiceLineItemID={line} "
            "AND h.HistoryClosedContextID IS NOT NULL AND h.HistoryClosedContextID=e.ContextID "
            "AND e.ResponsibleUserID=2 AND e.SessionAccount='sa_amy@localhost';"), '1')

    def test_reused_primary_key_continues_version_sequence(self):
        customer = self.customer()
        # Public creation allocates identifiers and has no customer-delete API.
        # Deliberately reuse a key through scoped grants to exercise the history
        # trigger invariant independently of those public interface restrictions.
        with self.temporary_grants('sa_amy', 'Customer', 'DELETE', 'INSERT'):
            self.actor('sa_amy', f'DELETE FROM Customer WHERE CustomerID={customer}; '
                       f"INSERT INTO Customer (CustomerID,Name) VALUES ({customer},'Temporal Customer');")
        self.assertEqual(self.value(f'SELECT GROUP_CONCAT(HistoryVersion ORDER BY HistoryVersion) FROM CustomerHistory WHERE CustomerID={customer};'), '1,2')
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM CustomerHistory WHERE CustomerID={customer} AND HistoryIsCurrent=1;'), '1')
        self.assertEqual(self.value('SELECT a.HistoryValidTo<b.HistoryValidFrom FROM CustomerHistory a '
            'JOIN CustomerHistory b ON a.CustomerID=b.CustomerID AND a.HistoryVersion=1 AND b.HistoryVersion=2 '
            f'WHERE a.CustomerID={customer};'), '1')

    def test_transaction_rollback_removes_business_history_and_event_changes(self):
        customer = self.customer()
        before = self.application_snapshot()
        # These direct-statement checks intentionally bypass the native DML
        # restriction; public mutation procedures own their transactions.
        with self.temporary_grants('sa_amy', 'Customer', 'UPDATE', 'INSERT'):
            self.actor('sa_amy', f"START TRANSACTION; UPDATE Customer SET Name='Rolled back' WHERE CustomerID={customer}; "
                       f"INSERT INTO Customer (CustomerID,Name) VALUES ({customer+1},'Rolled back insert'); ROLLBACK;")
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
        # The audit reader must leave a caller's transaction uncommitted.
        with self.temporary_grants('mgr_mike', 'Customer', 'UPDATE'):
            self.actor('mgr_mike', f"START TRANSACTION; UPDATE Customer SET Phone='Reader rollback' WHERE CustomerID={customer}; "
                       "CALL sp_ListAuditTrail('Customer',NULL,NULL,NULL,NULL,NULL,10); ROLLBACK;")
        self.assertEqual(self.application_snapshot(), before)

    def test_history_failure_rolls_back_the_entire_business_statement(self):
        before = self.application_snapshot()
        self.sql(f"USE `{self.database}`; CREATE TRIGGER test_HistoryFault BEFORE INSERT ON CustomerHistory "
                 "FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected history failure';")
        self.invoke('sp_CreateCustomer', 'Atomic failure', None, None, error='Injected history failure')
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value("SELECT COUNT(*) FROM Customer WHERE Name='Atomic failure';"), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalEvent;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')

    def test_concurrent_updates_serialize_history_versions(self):
        customer = self.customer()
        barrier = threading.Barrier(2)
        def update(phone):
            barrier.wait(timeout=10)
            return self.invoke('sp_UpdateCustomer', customer, 'Temporal Customer', phone, None)
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(update, ['first', 'second']))
        self.assertEqual(list(map(int, results)), [customer, customer])
        self.assertEqual(self.value(f'SELECT GROUP_CONCAT(HistoryVersion ORDER BY HistoryVersion),SUM(HistoryIsCurrent) '
                                   f'FROM CustomerHistory WHERE CustomerID={customer};'), '1,2,3\t1')
        phones = self.value(f'SELECT Phone FROM CustomerHistory WHERE CustomerID={customer} AND HistoryVersion>1 ORDER BY HistoryVersion;').splitlines()
        self.assertEqual(set(phones), {'first', 'second'})
        self.assertEqual(self.value(f'SELECT Phone FROM Customer WHERE CustomerID={customer};'), phones[-1])
        self.assertEqual(self.value("SELECT COUNT(*) FROM CustomerHistory a JOIN CustomerHistory b "
            "ON a.CustomerID=b.CustomerID AND b.HistoryVersion=a.HistoryVersion+1 "
            f"WHERE a.CustomerID={customer} AND a.HistoryValidTo=b.HistoryValidFrom "
            "AND a.HistoryValidFrom<a.HistoryValidTo;"), '2')
        self.assertEqual(self.value('SELECT COUNT(DISTINCT ContextID) FROM TemporalEvent;'), '3')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')

    def test_history_is_protected_even_after_accidental_direct_dml_grants(self):
        customer = self.customer()
        before = self.application_snapshot()
        self.actor('mgr_mike', f'UPDATE CustomerHistory SET Name=Name WHERE CustomerID={customer};', 'ERROR 1142')
        with self.temporary_grants('sa_amy', 'CustomerHistory', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'), \
                self.temporary_grants('sa_amy', 'TemporalEvent', 'INSERT', 'UPDATE', 'DELETE'):
            self.actor('sa_amy', f"SET @history_authorized=1; UPDATE CustomerHistory SET Name='Forged' WHERE CustomerID={customer};", 'VSM_HISTORY_WRITE_DENIED')
            self.actor('sa_amy', f'DELETE FROM CustomerHistory WHERE CustomerID={customer};', 'VSM_HISTORY_WRITE_DENIED')
            self.actor('sa_amy', "INSERT INTO CustomerHistory (CustomerID,Name,HistoryVersion,HistoryRecordedAt,HistoryOrigin) "
                       f"VALUES ({customer+1},'Forged',1,NOW(),'Insert');", 'VSM_HISTORY_WRITE_DENIED')
            self.actor('sa_amy', 'DELETE FROM TemporalEvent;', 'VSM_HISTORY_WRITE_DENIED')
            self.actor('sa_amy', "UPDATE TemporalEvent SET SessionAccount='forged';", 'VSM_HISTORY_WRITE_DENIED')
            self.actor('sa_amy', "INSERT INTO TemporalEvent (EntityType,RecordIdentifier,OperationType,ChangedAttributes,SessionAccount,EventTimestamp) "
                       "VALUES ('Customer','{}','Insert',JSON_ARRAY(),USER(),UTC_TIMESTAMP());", 'VSM_HISTORY_WRITE_DENIED')
            self.actor('sa_amy', "INSERT INTO TemporalWriteContext VALUES (CONNECTION_ID(),USER(),'Customer');", 'ERROR 1142')
            self.actor('sa_amy', "CALL sp_BeginTemporalEvent('Customer',JSON_OBJECT(),'Insert',JSON_ARRAY(),NULL,NULL,@id,@time,@user,@context);", 'ERROR 1370')
        self.actor('sa_amy', f'DELETE FROM CustomerHistory WHERE CustomerID={customer};', 'ERROR 1142')
        self.actor('sa_amy', 'DELETE FROM TemporalEvent;', 'ERROR 1142')
        self.assertEqual(self.application_snapshot(), before)

    def test_unregistered_actor_with_accidental_business_grant_is_rejected(self):
        self.admin_sql("CREATE USER 'unknown_test'@'localhost' IDENTIFIED BY 'Unknown#2026';")
        before = self.application_snapshot()
        with self.temporary_grants('unknown_test', 'Customer', 'INSERT'):
            self.actor('unknown_test', "SET @app_user_id=1; INSERT INTO Customer (CustomerID,Name) VALUES (7001,'Forged');", 'VSM_UNREGISTERED_SESSION')
        self.assertEqual(self.application_snapshot(), before)

    def test_maintenance_metadata_changes_have_system_attribution_not_a_forged_person(self):
        self.sql(f"USE `{self.database}`; SET @app_user_id = 1; SET @context_id = 'forged'; "
                 "INSERT INTO IndicatorValue VALUES ('history_category', 'X', 'System change', 1);")
        self.assertEqual(self.value("SELECT CONCAT(COALESCE(ResponsibleUserID, 'NULL'), ':', SessionAccount, ':', COALESCE(ContextID, 'NULL')) "
                                    "FROM TemporalEvent WHERE EntityType = 'IndicatorValue';"), 'NULL:vsm_developer@localhost:NULL')

    def test_reference_and_identity_policy_insert_update_delete_are_all_covered(self):
        self.sql(f"USE `{self.database}`; "
            "INSERT INTO IndicatorValue VALUES ('user_role', 'Dispatcher', 'Dispatcher', 40); "
            "UPDATE IndicatorValue SET Description = 'Dispatch team' WHERE IndicatorName = 'user_role' AND ValueCode = 'Dispatcher'; "
            "INSERT INTO UserRolePolicy (RoleType, RequiresTechnician) VALUES ('Dispatcher', 0); "
            "UPDATE UserRolePolicy SET RequiresTechnician = 1 WHERE RoleType = 'Dispatcher'; "
            "INSERT INTO RoleProcedurePermission (RoleType, ProcedureName) VALUES ('Dispatcher', 'sp_CreateServiceAppointment'); "
            "UPDATE RoleProcedurePermission SET ProcedureName = 'sp_CompleteRepair' WHERE RoleType = 'Dispatcher'; "
            "INSERT INTO DatabasePrincipal (SessionAccount, PrincipalType) VALUES ('history_service@localhost', 'Service'); "
            "UPDATE DatabasePrincipal SET SessionAccount = 'history_service_new@localhost' WHERE SessionAccount = 'history_service@localhost'; "
            "INSERT INTO PrincipalDelegation (SessionAccount, UserID, ProcedureName) VALUES ('history_service_new@localhost', 2, 'sp_CreateServiceAppointment'); "
            "UPDATE PrincipalDelegation SET UserID = 1 WHERE SessionAccount = 'history_service_new@localhost'; "
            "DELETE FROM PrincipalDelegation WHERE SessionAccount = 'history_service_new@localhost'; "
            "DELETE FROM DatabasePrincipal WHERE SessionAccount = 'history_service_new@localhost'; "
            "DELETE FROM RoleProcedurePermission WHERE RoleType = 'Dispatcher'; "
            "DELETE FROM UserRolePolicy WHERE RoleType = 'Dispatcher'; "
            "DELETE FROM IndicatorValue WHERE IndicatorName = 'user_role' AND ValueCode = 'Dispatcher';")
        for table in ('IndicatorValue', 'UserRolePolicy', 'RoleProcedurePermission', 'DatabasePrincipal', 'PrincipalDelegation'):
            with self.subTest(table=table):
                self.assertEqual(self.value(f"SELECT GROUP_CONCAT(DISTINCT OperationType ORDER BY OperationType) FROM TemporalEvent WHERE EntityType = '{table}';"), 'Delete,Insert,Update')
                self.assertEqual(self.value(f"SELECT COUNT(*) FROM `{table}History` WHERE HistoryOrigin <> 'Snapshot' AND HistoryUserID IS NOT NULL;"), '0')

    def test_master_data_prices_stock_roles_and_activation_are_recorded(self):
        name, email = json.loads(self.value('SELECT JSON_ARRAY(Name,Email) FROM Customer WHERE CustomerID=1;'))
        self.invoke('sp_UpdateCustomer', 1, name, '555', email)
        customer, vin, make, year = json.loads(self.value('SELECT JSON_ARRAY(CustomerID,VIN,Make,Year) FROM Vehicle WHERE VehicleID=1;'))
        self.invoke('sp_UpdateVehicle', 1, customer, vin, make, 'History model', year)
        name, phone, email = json.loads(self.value('SELECT JSON_ARRAY(Name,Phone,Email) FROM Technician WHERE TechnicianID=3;'))
        self.invoke('sp_UpdateTechnician', 3, name, phone, email, 1, user='mgr_mike')
        self.actor('mgr_mike', "SELECT PartNumber,PartName,UnitCost+1,UnitSellingPrice+2,MinimumInventoryLevel,ActiveStatus "
                   "INTO @part_number,@part_name,@cost,@price,@minimum,@active FROM Part WHERE PartID=1; "
                   "CALL sp_UpdatePart(1,@part_number,@part_name,@cost,@price,@minimum,@active,NULL); "
                   "SELECT QuantityOnHand+1 INTO @quantity FROM Part WHERE PartID=1; "
                   "CALL sp_AdjustPartInventory(1,@quantity,'History cycle count',NULL);")
        self.sql(f"UPDATE `{self.database}`.UserAccount SET RoleType='Manager',TechnicianID=NULL WHERE UserID=4;")
        for table in ('Customer', 'Vehicle', 'Technician', 'Part', 'UserAccount'):
            self.assertNotEqual(self.value(f"SELECT COUNT(*) FROM TemporalEvent WHERE EntityType='{table}';"), '0')
        self.assertEqual(self.value("SELECT Reason FROM TemporalEvent WHERE EntityType='Part' ORDER BY EventID DESC LIMIT 1;"), 'History cycle count')
        self.assertEqual(json.loads(self.value("SELECT ChangedAttributes FROM TemporalEvent WHERE EntityType='Part' ORDER BY EventID LIMIT 1;")), ['UnitCost', 'UnitSellingPrice'])

    def test_delegated_completion_records_both_identities_and_shared_context(self):
        self.service()
        appointment = self.book('svc_test', '2')
        repair = self.open_repair(appointment)
        self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben')
        self.actor('svc_test', f"CALL sp_CompleteRepair({repair}, 1, 3, '[{{\"partId\":1,\"qty\":1}}]');")
        self.assertEqual(self.value("SELECT CONCAT(COUNT(*), ':', COUNT(DISTINCT ContextID), ':', MIN(ResponsibleUserID)) "
            "FROM TemporalEvent WHERE SessionAccount = 'svc_test@localhost' AND EntityType IN ('Repair', 'Part', 'PartsUsage');"), '3:1:3')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')

    def test_late_procedure_failure_rolls_back_history_but_retains_existing_rejection_log(self):
        self.service()
        appointment = self.book()
        repair = self.open_repair(appointment)
        self.invoke('sp_SetRepairStatus', repair, 'In Progress', user='tech_ben')
        before = self.application_snapshot()
        self.sql(f"USE `{self.database}`; CREATE TRIGGER test_RepairAfterFault AFTER UPDATE ON Repair "
                 "FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected late repair failure';")
        self.actor('svc_test', f"CALL sp_CompleteRepair({repair},1,3,'[{{\"partId\":1,\"qty\":1}}]');", 'Injected late repair failure')
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value("SELECT CONCAT(SessionAccount,':',UserID) FROM AuditLog WHERE Action='Rejected' ORDER BY AuditLogID DESC LIMIT 1;"), 'svc_test@localhost:3')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')

    def test_audit_view_payloads_filters_and_keyset_pages_match_the_event_directory(self):
        customer = self.customer()
        self.invoke('sp_UpdateCustomer', customer, 'Temporal Customer', 'first', None)
        self.invoke('sp_UpdateCustomer', customer, 'Temporal Customer', 'second', None)
        self.customer()
        first = self.actor('mgr_mike', f"CALL sp_ListAuditTrail('Customer',JSON_OBJECT('CustomerID',{customer}),2,'2000-01-01','2100-01-01',NULL,2);").splitlines()
        self.assertEqual(len(first), 2)
        ids = [int(row.split('\t')[0]) for row in first]
        self.assertEqual(ids, sorted(ids, reverse=True))
        second = self.actor('mgr_mike', f"CALL sp_ListAuditTrail('Customer',JSON_OBJECT('CustomerID',{customer}),2,NULL,NULL,{ids[-1]},2);").splitlines()
        self.assertEqual(len(second), 1)
        all_ids = ids+[int(second[0].split('\t')[0])]
        expected = self.value("SELECT EventID FROM TemporalEvent WHERE EntityType='Customer' AND RecordIdentifier="
            f"CAST(JSON_OBJECT('CustomerID',{customer}) AS CHAR CHARACTER SET utf8mb4) ORDER BY EventID DESC;")
        self.assertEqual(all_ids, list(map(int, expected.splitlines())))
        payload = json.loads(self.value(f'SELECT JSON_ARRAY(PreviousValue,NewValue) FROM vw_AuditTrail WHERE EventID={ids[0]};'))
        self.assertEqual([value['Phone'] for value in payload], ['first', 'second'])
        self.assertEqual(self.actor('mgr_mike', "CALL sp_ListAuditTrail('Customer',NULL,3,NULL,NULL,NULL,10);"), '')

    def test_audit_reader_rejects_invalid_filters_and_unauthorized_readers(self):
        self.actor('sa_amy', 'SELECT * FROM vw_AuditTrail;', 'ERROR 1142')
        self.actor('tech_ben', 'CALL sp_ListAuditTrail(NULL, NULL, NULL, NULL, NULL, NULL, 10);', 'ERROR 1370')
        for args in ("NULL, NULL, NULL, NULL, NULL, NULL, 201", "NULL, NULL, NULL, NULL, NULL, NULL, 0",
                     "NULL, NULL, NULL, '2030-01-02', '2030-01-01', NULL, 10"):
            self.actor('mgr_mike', f'CALL sp_ListAuditTrail({args});', 'VSM_INVALID_AUDIT_QUERY')
        self.actor('mgr_mike', "CALL sp_ListAuditTrail('Missing', NULL, NULL, NULL, NULL, NULL, 10);", 'VSM_INVALID_AUDIT_QUERY')

    def test_read_only_validation_and_refused_rebuild_preserve_history_and_generic_audit(self):
        customer = self.customer()
        self.invoke('sp_UpdateCustomer', customer, 'Updated temporal customer', None, None)
        line = int(self.invoke('sp_CreateInvoiceLineItem', 3, 'Deleted temporal line', 1, 12).split('\t')[-1])
        self.invoke('sp_DeleteInvoiceLineItem', line)
        before = self.application_snapshot()
        self.assertEqual(len(before), 42)
        self.validate_current_schema()
        self.assertEqual(self.application_snapshot(), before)
        refused = self.build()
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('Refusing existing database', refused.stderr)
        self.assertEqual(self.application_snapshot(), before)
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM CustomerHistory WHERE CustomerID={customer};'), '2')
        self.assertEqual(self.value(f'SELECT HistoryCloseOperation FROM InvoiceLineItemHistory WHERE InvoiceLineItemID={line};'), 'Delete')

    def test_pagination_uses_indexed_event_keys_before_hydrating_version_payloads(self):
        self.actor('sa_amy', '\n'.join(f"CALL sp_CreateCustomer('History scale {number}',NULL,NULL,NULL);" for number in range(300)))
        plan = self.value("EXPLAIN FORMAT=JSON SELECT EventID FROM TemporalEvent "
                          "WHERE EntityType='Customer' AND EventID<250 ORDER BY EventID DESC LIMIT 20;")
        def index_names(node):
            if isinstance(node, dict):
                for key, value in node.items():
                    if key in ('key', 'index_name'):
                        yield value
                    yield from index_names(value)
            elif isinstance(node, list):
                for value in node:
                    yield from index_names(value)
        self.assertTrue(set(index_names(json.loads(plan))) & {'PRIMARY', 'idx_TemporalEvent_Entity'}, plan)
        rows = self.actor('mgr_mike', 'CALL sp_ListAuditTrail(NULL,NULL,NULL,NULL,NULL,NULL,20);').splitlines()
        self.assertEqual(len(rows), 20)
        self.assertEqual([int(row.split('\t')[0]) for row in rows], list(range(300, 280, -1)))

    def test_direct_insert_after_accidental_grant_cannot_forge_temporal_context(self):
        # Retain the direct-statement NULL-context contract separately from
        # current procedures, which generate protected operation contexts.
        with self.temporary_grants('sa_amy', 'Customer', 'INSERT'):
            customer = int(self.actor('sa_amy', "SET timestamp=946684800; SET time_zone='+12:00'; "
                "SET @context_id='forged'; INSERT INTO Customer (Name) VALUES ('Direct temporal customer'); "
                "SELECT LAST_INSERT_ID();"))
        self.assertEqual(self.value("SELECT CONCAT(HistoryVersion,':',HistoryUserID,':',HistorySessionAccount) "
                                    f"FROM CustomerHistory WHERE CustomerID={customer};"), '1:2:sa_amy@localhost')
        self.assertEqual(self.value("SELECT ABS(TIMESTAMPDIFF(SECOND,HistoryValidFrom,UTC_TIMESTAMP()))<10 "
            f"AND HistoryContextID IS NULL FROM CustomerHistory WHERE CustomerID={customer};"), '1')
        self.assertEqual(self.value("SELECT ContextID IS NULL FROM TemporalEvent WHERE EntityType='Customer' "
                                    "AND OperationType='Insert';"), '1')
        self.assertEqual(self.value("SELECT COUNT(*) FROM AuditLog WHERE AffectedEntity='Customer' "
                                    f"AND AffectedRecordID={customer};"), '0')
        self.actor('sa_amy', "INSERT INTO Customer (Name) VALUES ('Denied');", 'ERROR 1142')

    def test_public_update_history_fault_restores_closed_version_and_transaction(self):
        customer = self.customer()
        before = self.application_snapshot()
        self.sql(f"USE `{self.database}`; CREATE TRIGGER test_HistoryAfterFault AFTER INSERT ON CustomerHistory "
                 "FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected successor-history failure';")
        self.invoke('sp_UpdateCustomer', customer, 'Rolled back', 'Uncommitted', None,
                    error='Injected successor-history failure')
        self.assert_only_rejection_added(before)
        self.assertEqual(self.value(f'SELECT HistoryVersion,HistoryIsCurrent FROM CustomerHistory WHERE CustomerID={customer};'), '1\t1')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')

    def test_direct_updates_after_accidental_grant_serialize_history_versions(self):
        customer = self.customer()
        env = os.environ.copy()
        env['MYSQL_PWD'] = 'Advisor#2026'
        with self.temporary_grants('sa_amy', 'Customer', 'UPDATE'):
            first = subprocess.Popen([self.mysql, '--no-defaults', '--protocol=SOCKET', f'--socket={self.socket}',
                '--user=sa_amy', f'--database={self.database}', '--batch', '--raw', '--skip-column-names',
                '--skip-force', '--skip-reconnect', '--unbuffered'],
                env=env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                first.stdin.write(f"START TRANSACTION; UPDATE Customer SET Phone='first' WHERE CustomerID={customer}; "
                                  "SELECT 'locked'; SELECT SLEEP(1); COMMIT;\n")
                first.stdin.close()
                first.stdin = None
                self.assertEqual(first.stdout.readline().strip(), 'locked')
                self.actor('sa_amy', f"UPDATE Customer SET Phone='second' WHERE CustomerID={customer};")
                out, err = first.communicate(timeout=10)
                self.assertEqual(first.returncode, 0, out + err)
            finally:
                if first.poll() is None:
                    first.kill()
                    first.communicate(timeout=10)
        self.assertEqual(self.value(f'SELECT GROUP_CONCAT(HistoryVersion ORDER BY HistoryVersion) FROM CustomerHistory WHERE CustomerID={customer};'), '1,2,3')
        self.assertEqual(self.value(f'SELECT Phone FROM CustomerHistory WHERE CustomerID={customer} AND HistoryIsCurrent=1;'), 'second')
        self.assertEqual(self.value("SELECT COUNT(*) FROM CustomerHistory a JOIN CustomerHistory b "
            "ON a.CustomerID=b.CustomerID AND b.HistoryVersion=a.HistoryVersion+1 "
            f"WHERE a.CustomerID={customer} AND a.HistoryValidTo=b.HistoryValidFrom;"), '2')
        self.actor('sa_amy', f"UPDATE Customer SET Phone='Denied' WHERE CustomerID={customer};", 'ERROR 1142')

    def test_audit_reader_is_not_implied_by_unrelated_table_read(self):
        self.admin_sql("CREATE USER 'unknown_test'@'localhost' IDENTIFIED BY 'Unknown#2026';")
        before = self.application_snapshot()
        with self.temporary_grants('unknown_test', 'Customer', 'SELECT'):
            self.assertNotEqual(self.actor('unknown_test', 'SELECT COUNT(*) FROM Customer;'), '')
            self.actor('unknown_test', 'CALL sp_ListAuditTrail(NULL,NULL,NULL,NULL,NULL,NULL,10);', 'ERROR 1370')
            self.actor('unknown_test', 'SELECT * FROM vw_AuditTrail;', 'ERROR 1142')
        self.assertEqual(self.application_snapshot(), before)

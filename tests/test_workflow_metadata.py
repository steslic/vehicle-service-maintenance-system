"""Descriptive W1 metadata and the unchanged steps 1–2 workflow baseline."""

import json

from actor_test_support import RegisteredActorMixin
from current_build_support import CurrentBuildTestCase


class WorkflowMetadataTests(RegisteredActorMixin, CurrentBuildTestCase):
    def rows(self, sql):
        return {tuple(json.loads(row)) for row in self.value(sql).splitlines()}

    def book(self, day):
        return int(self.actor('sa_amy',
            'CALL sp_CreateServiceAppointment(1,5,1,NULL,'
            f"TIMESTAMP(CURDATE()+INTERVAL {day} DAY,'08:00:00'),'Metadata baseline',60);"))

    def test_state_catalog_matches_current_statuses_initial_states_and_locks(self):
        # Independent business expectations, rather than deriving flags from seed SQL.
        states = {
            'ServiceAppointment': ('appointment_status', 'Scheduled',
                ['Scheduled', 'Checked In', 'In Progress', 'Completed', 'Cancelled', 'No Show'],
                {'Completed', 'Cancelled', 'No Show'}),
            'Repair': ('repair_status', 'Open',
                ['Open', 'In Progress', 'Completed', 'Cancelled'], {'Completed', 'Cancelled'}),
            'RepairEstimate': ('estimate_status', 'Draft',
                ['Draft', 'Pending Approval', 'Approved', 'Rejected', 'Expired', 'Finalized'],
                {'Rejected', 'Expired', 'Finalized'}),
            'Invoice': ('invoice_status', 'Draft', ['Draft', 'Finalized'], {'Finalized'}),
        }
        expected = set()
        for entity, (indicator, initial, statuses, terminal) in states.items():
            for status in statuses:
                expected.add((entity, status, int(status == initial), int(status in terminal),
                              int(status == 'Finalized'), indicator,
                              entity if status == initial else None))
        self.assertEqual(self.rows('SELECT JSON_ARRAY(EntityType,Status,IsInitial,IsTerminal,'
            'LocksFinancialContent,StatusIndicator,InitialEntity) FROM WorkflowState;'), expected)
        self.assertEqual(self.rows('SELECT JSON_ARRAY(StatusIndicator,Status) FROM WorkflowState;'),
            self.rows("SELECT JSON_ARRAY(IndicatorName,ValueCode) FROM IndicatorValue WHERE "
                      "IndicatorName IN ('appointment_status','repair_status','estimate_status','invoice_status');"))

    def test_transition_and_role_matrix_matches_each_current_entry_point(self):
        advisor_manager = ('Service Advisor', 'Manager')
        technician_manager = ('Technician', 'Manager')
        matrix = [
            ('ServiceAppointment', 'Scheduled', 'Checked In', 'sp_SetServiceAppointmentStatus', advisor_manager),
            ('ServiceAppointment', 'Scheduled', 'Cancelled', 'sp_SetServiceAppointmentStatus', advisor_manager),
            ('ServiceAppointment', 'Scheduled', 'No Show', 'sp_SetServiceAppointmentStatus', advisor_manager),
            ('ServiceAppointment', 'Checked In', 'In Progress', 'sp_SetServiceAppointmentStatus', advisor_manager),
            ('ServiceAppointment', 'In Progress', 'Completed', 'sp_SetServiceAppointmentStatus', advisor_manager),
            ('Repair', 'Open', 'In Progress', 'sp_SetRepairStatus', technician_manager),
            ('Repair', 'Open', 'Cancelled', 'sp_SetRepairStatus', technician_manager),
            ('Repair', 'In Progress', 'Cancelled', 'sp_SetRepairStatus', technician_manager),
            ('Repair', 'In Progress', 'Completed', 'sp_SetRepairStatus', ('Manager',)),
            ('Repair', 'In Progress', 'Completed', 'sp_CompleteRepair', technician_manager),
            ('RepairEstimate', 'Draft', 'Pending Approval', 'sp_SubmitRepairEstimate', advisor_manager),
            ('RepairEstimate', 'Pending Approval', 'Approved', 'sp_DecideRepairEstimate', ('Manager',)),
            ('RepairEstimate', 'Pending Approval', 'Rejected', 'sp_DecideRepairEstimate', ('Manager',)),
            ('RepairEstimate', 'Pending Approval', 'Expired', 'sp_ExpireRepairEstimate', advisor_manager),
            ('RepairEstimate', 'Approved', 'Finalized', 'sp_FinalizeRepairEstimate', advisor_manager),
            ('Invoice', 'Draft', 'Finalized', 'sp_FinalizeInvoice', advisor_manager),
        ]
        self.assertEqual(self.rows('SELECT JSON_ARRAY(EntityType,FromStatus,ToStatus,ProcedureName,'
                                  'RequiresReason) FROM WorkflowTransition;'),
                         {(*row[:4], 0) for row in matrix})
        self.assertEqual(self.rows('SELECT JSON_ARRAY(EntityType,FromStatus,ToStatus,ProcedureName,'
                                  'RoleType) FROM WorkflowTransitionRole;'),
                         {(*row[:4], role) for row in matrix for role in row[4]})
        self.assertEqual(self.value('SELECT COUNT(*) FROM WorkflowTransition t JOIN WorkflowState s '
            'ON s.EntityType=t.EntityType AND s.Status=t.FromStatus WHERE s.IsTerminal=1;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM WorkflowTransitionRole w '
            'LEFT JOIN RoleProcedurePermission p ON p.RoleType=w.RoleType AND p.ProcedureName=w.ProcedureName '
            'WHERE p.RoleType IS NULL;'), '0')

    def test_invalid_metadata_is_rejected_without_partial_writes(self):
        cases = [
            ("INSERT INTO WorkflowState(EntityType,Status) VALUES ('Vehicle','Draft')", 3819),
            ("INSERT INTO WorkflowState(EntityType,Status) VALUES ('Repair','Approved')", 1452),
            ("INSERT INTO WorkflowState(EntityType,Status) VALUES ('Repair','Open')", 1062),
            ("UPDATE WorkflowState SET IsInitial=2 WHERE EntityType='Repair' AND Status='Open'", 3819),
            ("UPDATE WorkflowState SET IsTerminal=2 WHERE EntityType='Repair' AND Status='Open'", 3819),
            ("UPDATE WorkflowState SET LocksFinancialContent=2 WHERE EntityType='Invoice' AND Status='Draft'", 3819),
            ("UPDATE WorkflowState SET IsTerminal=1 WHERE EntityType='Repair' AND Status='Open'", 3819),
            ("UPDATE WorkflowState SET IsInitial=1 WHERE EntityType='Repair' AND Status='In Progress'", 1062),
            ("UPDATE WorkflowState SET LocksFinancialContent=1 WHERE EntityType='Repair' AND Status='Open'", 3819),
            ("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) "
             "VALUES ('Repair','Missing','Completed','sp_SetRepairStatus')", 1452),
            ("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) "
             "VALUES ('Repair','Open','Approved','sp_SetRepairStatus')", 1452),
            ("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) "
             "VALUES ('Repair','Open','Completed','sp_MissingProcedure')", 1452),
            ("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) "
             "VALUES ('Repair','Open','Open','sp_SetRepairStatus')", 3819),
            ("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName,RequiresReason) "
             "SELECT EntityType,FromStatus,ToStatus,ProcedureName,RequiresReason FROM WorkflowTransition LIMIT 1", 1062),
            ("UPDATE WorkflowTransition SET RequiresReason=2", 3819),
            ("INSERT INTO WorkflowTransitionRole VALUES "
             "('Repair','Open','Completed','sp_SetRepairStatus','Manager')", 1452),
            ("INSERT INTO WorkflowTransitionRole VALUES "
             "('Repair','Open','In Progress','sp_SetRepairStatus','Unknown')", 1452),
            ("INSERT INTO WorkflowTransitionRole SELECT * FROM WorkflowTransitionRole LIMIT 1", 1062),
            ("DELETE FROM WorkflowState WHERE EntityType='Repair' AND Status='In Progress'", 1451),
            ("DELETE FROM WorkflowTransition WHERE EntityType='Repair' AND FromStatus='Open' "
             "AND ToStatus='In Progress'", 1451),
        ]
        before = self.application_snapshot()
        for statement, number in cases:
            with self.subTest(statement=statement):
                result = self.sql(f'USE `{self.database}`; START TRANSACTION; {statement}; ROLLBACK;', check=False)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(f'ERROR {number} ', result.stderr)
        self.assertEqual(self.application_snapshot(), before)

    def test_application_roles_cannot_mutate_workflow_metadata(self):
        before = self.application_snapshot()
        for user in ('sa_amy', 'tech_ben', 'mgr_mike'):
            for table in ('WorkflowState', 'WorkflowTransition', 'WorkflowTransitionRole'):
                for statement in (f'INSERT INTO {table} SELECT * FROM {table} LIMIT 1',
                                  f'UPDATE {table} SET EntityType=EntityType',
                                  f'DELETE FROM {table}'):
                    with self.subTest(user=user, statement=statement):
                        self.actor(user, statement + ';', error='ERROR 1142')
        self.assertEqual(self.application_snapshot(), before)

    def test_descriptive_metadata_does_not_yet_change_runtime_rules(self):
        first = self.book(150)
        self.value("UPDATE WorkflowTransition SET RequiresReason=1 WHERE EntityType='ServiceAppointment' "
                   "AND FromStatus='Scheduled' AND ToStatus='Checked In'; "
                   "DELETE FROM WorkflowTransitionRole WHERE EntityType='ServiceAppointment' "
                   "AND FromStatus='Scheduled' AND ToStatus='Checked In' AND RoleType='Service Advisor';")
        self.actor('sa_amy', f"CALL sp_SetServiceAppointmentStatus({first},'Checked In',NULL,NULL);")
        self.value("DELETE FROM WorkflowTransitionRole WHERE EntityType='ServiceAppointment' "
                   "AND FromStatus='Scheduled' AND ToStatus='Checked In'; "
                   "DELETE FROM WorkflowTransition WHERE EntityType='ServiceAppointment' "
                   "AND FromStatus='Scheduled' AND ToStatus='Checked In';")
        second = self.book(151)
        self.actor('sa_amy', f"CALL sp_SetServiceAppointmentStatus({second},'Checked In',NULL,NULL);")
        third = self.book(152)
        self.value("INSERT INTO WorkflowTransition(EntityType,FromStatus,ToStatus,ProcedureName) VALUES "
                   "('ServiceAppointment','Scheduled','Completed','sp_SetServiceAppointmentStatus'); "
                   "INSERT INTO WorkflowTransitionRole VALUES "
                   "('ServiceAppointment','Scheduled','Completed','sp_SetServiceAppointmentStatus','Service Advisor');")
        self.actor('sa_amy', f"CALL sp_SetServiceAppointmentStatus({third},'Completed',NULL,NULL);",
                   error='VSM_INVALID_TRANSITION')
        self.assertEqual(self.value(f'SELECT Status FROM ServiceAppointment WHERE AppointmentID={third};'), 'Scheduled')
        self.assertEqual(self.value('SELECT COUNT(*) FROM OperationContext;'), '0')
        self.assertEqual(self.value('SELECT COUNT(*) FROM TemporalWriteContext;'), '0')

    def test_procedure_entitlement_revocation_remains_independent(self):
        appointment = self.book(150)
        self.value("DELETE FROM RoleProcedurePermission WHERE RoleType='Service Advisor' "
                   "AND ProcedureName='sp_SetServiceAppointmentStatus';")
        self.assertEqual(self.value("SELECT COUNT(*) FROM WorkflowTransitionRole "
            "WHERE ProcedureName='sp_SetServiceAppointmentStatus' AND RoleType='Service Advisor';"), '5')
        self.actor('sa_amy', f"CALL sp_SetServiceAppointmentStatus({appointment},'Checked In',NULL,NULL);",
                   error='VSM_OPERATION_DENIED')
        self.assertEqual(self.value(f'SELECT Status FROM ServiceAppointment WHERE AppointmentID={appointment};'), 'Scheduled')

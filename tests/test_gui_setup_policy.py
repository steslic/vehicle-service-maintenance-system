"""Fast GUI orchestration policy, failure ordering and secret-handling tests."""

import contextlib
import io
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import setup_gui
from schema_validation import load_contract
from service_provisioning import ProvisioningError


class GuiSetupPolicyTests(unittest.TestCase):
    def test_reviewed_policy_contains_no_numeric_ids_or_extra_procedures(self):
        policy,tables,procedures=setup_gui.load_gui_policy(ROOT,load_contract(ROOT/'sql'))
        self.assertEqual(len(procedures),35)
        self.assertEqual(sum(len(person['procedures']) for person in policy['employees'].values()),59)
        self.assertEqual(set(policy['employees']['tech_ben']['procedures']),{'sp_SetRepairStatus','sp_CompleteRepair'})
        self.assertNotIn('sp_ListAuditTrail',procedures)
        self.assertTrue({'Email','Phone','VIN'} <= set().union(*tables.values()))
        self.assertNotIn('CreatedByUserID', tables['Repair'])
        self.assertNotIn('userId',json.dumps(policy))

    def test_fresh_catalog_requires_region_display_metadata(self):
        source = (ROOT / 'sql/06_sample_data.sql').read_text()
        block = source.split('-- BEGIN GUI METADATA\n', 1)[1].split('-- END GUI METADATA', 1)[0]
        catalog = [[domain.replace("''", "'"), key.replace("''", "'"), description.replace("''", "'"), int(order)]
                   for domain, key, description, order in re.findall(
                       r"\(\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*(\d+)\s*\)", block)]
        with patch.object(setup_gui, 'rows', return_value=catalog):
            setup_gui.verify_catalog(None)
        invalid = [list(row) for row in catalog]
        region = next(row for row in invalid if row[:2] == ['gui_detail_appointments', 'regionName'])
        region[2] = json.dumps(dict(label='Region', kind='text', grid=False))
        with patch.object(setup_gui, 'rows', return_value=invalid):
            with self.assertRaisesRegex(ProvisioningError, 'region display'):
                setup_gui.verify_catalog(None)

    def test_bad_arguments_cannot_echo_secrets_or_enable_existing_build_reset_flags(self):
        for args in [['--password=secret-sentinel'],['--dev-reset'],['--with-demo-accounts'],['--database','vsm_dev_new','--host','localhost']]:
            result=subprocess.run([sys.executable,'-B',str(ROOT/'scripts/setup_gui.py'),*args],text=True,capture_output=True)
            self.assertEqual(result.returncode,2)
            self.assertNotIn('secret-sentinel',result.stdout+result.stderr)

    def test_child_failure_hides_stdout_stderr_and_driver_messages(self):
        failed=subprocess.CompletedProcess([],1,stdout='private-secret SQL',stderr='driver private-secret')
        with patch.object(setup_gui.subprocess,'run',return_value=failed):
            with self.assertRaises(ProvisioningError) as error:setup_gui.run_child([], {})
        self.assertNotIn('private-secret',str(error.exception))
        self.assertEqual(setup_gui.child_environment(MYSQL_PWD='test-owner').get('MYSQL_PWD'),'test-owner')
        with patch.dict(os.environ,{'OIDC_CLIENT_SECRET':'private-secret','MYSQL_PASSWORD':'private-secret','VSM_SERVICE_PASSWORD':'private-secret'}):
            self.assertFalse({'OIDC_CLIENT_SECRET','MYSQL_PASSWORD','VSM_SERVICE_PASSWORD'} & setup_gui.child_environment().keys())

    def test_employee_resolution_refuses_ambiguous_profiles_and_unverified_roles(self):
        policy={'employees':{'mgr_mike':{'role':'Manager','procedures':[]}}}
        for records in ([],[[71,'mgr_mike','Manager',None,0,None]]*2,[[71,'mgr_mike','Technician',1,1,1]],[[71,'MGR_MIKE','Manager',None,0,None]]):
            with patch.object(setup_gui,'rows',return_value=records):
                with self.assertRaises(ProvisioningError):setup_gui.resolve_employees(None,policy)

    def test_every_child_failure_stops_without_reporting_ready_or_calling_later_steps(self):
        class Connection:
            def run(self,sql):
                if 'JSON_ARRAY(USER(),CURRENT_USER())' in sql:return json.dumps(['vsm_admin@localhost']*2)
                if 'FROM mysql.user' in sql:return ''
                if 'GET_LOCK' in sql:return '1'
                return '0'
        policy,tables,_=setup_gui.load_gui_policy(ROOT,load_contract(ROOT/'sql'))
        employees={'mgr_mike':71,'sa_amy':92,'tech_ben':83}
        delegations={(employees[name],procedure) for name,person in policy['employees'].items() for procedure in person['procedures']}
        actions=setup_gui.fresh_actions(tables,delegations)
        def report(actions,state):
            return 'SERVICE PLAN: '+json.dumps({'database':'vsm_dev_new','service':'shop_service@localhost','profiles':sorted(policy['readProfiles']),'actions':actions,'state':state})
        outputs=['build passed',report(actions,'changes-required'),report(actions,'changes-required')+'\nSERVICE VERIFIED: checked',report([],'noop')]
        for fail_at in range(6):
            calls=[]
            @contextlib.contextmanager
            def connection(*args):
                yield Connection()
                if fail_at==5:raise RuntimeError('private-secret cleanup failure')
            validations=[]
            def validate(*args):
                validations.append(1)
                if fail_at==4 and len(validations)==2:raise RuntimeError('private-secret final validation failure')
            def child(command,env):
                calls.append(command)
                if len(calls)-1==fail_at:raise RuntimeError('private-secret driver payload')
                return outputs[len(calls)-1]
            output=io.StringIO()
            with patch.dict(os.environ,{'MYSQL_PWD':'test-owner','VSM_ADMIN_PASSWORD':'test-admin','VSM_SERVICE_PASSWORD':'test-service'}), \
                 patch.object(setup_gui,'connect',side_effect=connection), \
                 patch.object(setup_gui,'verify_environment'),patch.object(setup_gui,'verify_build_privileges'), \
                 patch.object(setup_gui,'validate_service_schema',side_effect=validate),patch.object(setup_gui,'verify_catalog'), \
                 patch.object(setup_gui,'resolve_employees',return_value=(employees,delegations)), \
                 patch.object(setup_gui.subprocess,'check_output',return_value='test version'), \
                 patch.object(setup_gui,'run_child',side_effect=child),contextlib.redirect_stdout(output):
                self.assertEqual(setup_gui.main(['--database','vsm_dev_new','--socket','/tmp/test.sock']),1)
            self.assertEqual(len(calls),min(fail_at+1,4))
            self.assertNotIn('GUI SETUP SUCCESS:',output.getvalue())
            self.assertNotIn('private-secret',output.getvalue())

"""Data-only GUI catalog installation under the existing history/security guards."""

import json
from current_build_support import CurrentBuildTestCase


class GuiMetadataInstallationTests(CurrentBuildTestCase):
    def test_parts_usage_name_update_preserves_data_and_refuses_customized_layout(self):
        self.assert_success(self.build())
        where = "IndicatorName='gui_manage_parts-usage'"
        query = f'SELECT JSON_ARRAY(ValueCode,Description,DisplayOrder) FROM IndicatorValue WHERE {where} ORDER BY DisplayOrder,ValueCode;'
        fresh = self.value(query)
        self.assertEqual([json.loads(row)[0] for row in fresh.splitlines()],
                         ['partsUsageId','repairId','partId','partName','quantityUsed','unitSellingPriceAtUse','unitCostAtUse','usedDateTime'])
        self.value(f"DELETE FROM IndicatorValue WHERE {where} AND ValueCode='partName'; "
                   f"UPDATE IndicatorValue SET DisplayOrder=DisplayOrder-1 WHERE {where} AND DisplayOrder>=5;")
        update = (self.fixture / 'sql/maintenance/parts_usage_name.sql').read_text()
        before = self.application_snapshot(exclude=('IndicatorValue','IndicatorValueHistory','TemporalEvent'))
        self.assertIn('APPLIED: part name added', self.value(update))
        self.assertEqual(self.value(query), fresh)
        self.assertEqual(self.application_snapshot(exclude=('IndicatorValue','IndicatorValueHistory','TemporalEvent')), before)
        history = self.value(f'SELECT COUNT(*) FROM IndicatorValueHistory WHERE {where};')
        self.assertIn('NOOP:', self.value(update))
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM IndicatorValueHistory WHERE {where};'), history)
        self.value(f"DELETE FROM IndicatorValue WHERE {where} AND ValueCode='partName';")
        partial = self.value(query)
        self.assertIn('REFUSED:', self.value(update))
        self.assertEqual(self.value(query), partial)

    def test_repair_type_dropdown_update_is_targeted_repeatable_and_refuses_partial_metadata(self):
        self.assert_success(self.build())
        key = "IndicatorName IN ('gui_form_m45','gui_form_m51') AND ValueCode='repairType'"
        query = f'SELECT JSON_ARRAY(IndicatorName,Description,DisplayOrder) FROM IndicatorValue WHERE {key} ORDER BY IndicatorName;'
        fresh = self.value(query)
        self.assertEqual([json.loads(json.loads(row)[1])['kind'] for row in fresh.splitlines()], ['choice', 'choice'])
        legacy = '{"label":"Repair type","kind":"text","required":true,"maxLength":100}'
        self.value(f"UPDATE IndicatorValue SET Description='{legacy}' WHERE {key};")
        update = (self.fixture / 'sql/maintenance/repair_type_dropdown.sql').read_text()
        before = self.application_snapshot(exclude=('IndicatorValue', 'IndicatorValueHistory', 'TemporalEvent'))
        self.assertIn('APPLIED: two repair-type form rows updated', self.value(update))
        self.assertEqual(self.value(query), fresh)
        self.assertEqual(self.application_snapshot(exclude=('IndicatorValue', 'IndicatorValueHistory', 'TemporalEvent')), before)
        history = self.value(f'SELECT COUNT(*) FROM IndicatorValueHistory WHERE {key};')
        self.assertIn('NOOP: repair-type dropdowns already configured', self.value(update))
        self.assertEqual(self.value(f'SELECT COUNT(*) FROM IndicatorValueHistory WHERE {key};'), history)
        # A mixed old/new installation must not silently update just one row.
        self.value(f"UPDATE IndicatorValue SET Description='{legacy}' WHERE IndicatorName='gui_form_m45' AND ValueCode='repairType';")
        partial = self.value(query)
        self.assertIn('REFUSED:', self.value(update))
        self.assertEqual(self.value(query), partial)

    def test_existing_database_accepts_only_the_catalog_block_without_rebuilding_or_changing_business_data(self):
        self.assert_success(self.build())
        query = ("SELECT JSON_ARRAY(IndicatorName,ValueCode,Description,DisplayOrder) FROM IndicatorValue "
                 "WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!' ORDER BY IndicatorName,ValueCode;")
        expected = self.value(query)
        rows = [json.loads(line) for line in expected.splitlines()]
        self.assertEqual(len(rows), 362)
        for _, _, description, _ in rows:
            self.assertIsInstance(json.loads(description), dict)
        excluded = ('IndicatorValue', 'IndicatorValueHistory', 'TemporalEvent')
        business = self.application_snapshot(exclude=excluded)
        # Simulate an existing installation with no GUI configuration, retaining
        # every definition, procedure and business/reference record.
        self.value("DELETE FROM IndicatorValue WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!';")
        self.assertEqual(self.value('SELECT COUNT(*) FROM IndicatorValue;'), '101')
        source = (self.fixture / 'sql/06_sample_data.sql').read_text()
        block = source.split('-- BEGIN GUI METADATA\n', 1)[1].split('-- END GUI METADATA', 1)[0]
        self.value('START TRANSACTION;\n' + block + '\nCOMMIT;')
        self.assertEqual(self.value(query), expected)
        self.assertEqual(self.application_snapshot(exclude=excluded), business)
        self.assertEqual(self.value("SELECT COUNT(*) FROM IndicatorValueHistory WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!' "
                                    "AND HistoryIsCurrent=1 AND HistoryOrigin='Insert' AND HistoryUserID IS NULL;"), '362')
        self.validate_current_schema()
        # An accidental replay is rejected, never treated as an overwrite.
        duplicate = self.sql(f'USE `{self.database}`; START TRANSACTION;\n' + block + '\nCOMMIT;', check=False)
        self.assertNotEqual(duplicate.returncode, 0)
        self.assertEqual(self.value(query), expected)

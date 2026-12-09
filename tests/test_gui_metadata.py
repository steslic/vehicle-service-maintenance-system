"""Data-only GUI catalog installation under the existing history/security guards."""

import json
from current_build_support import CurrentBuildTestCase


class GuiMetadataInstallationTests(CurrentBuildTestCase):
    def test_existing_database_accepts_only_the_catalog_block_without_rebuilding_or_changing_business_data(self):
        self.assert_success(self.build())
        query = ("SELECT JSON_ARRAY(IndicatorName,ValueCode,Description,DisplayOrder) FROM IndicatorValue "
                 "WHERE IndicatorName LIKE 'gui!_%' ESCAPE '!' ORDER BY IndicatorName,ValueCode;")
        expected = self.value(query)
        rows = [json.loads(line) for line in expected.splitlines()]
        self.assertEqual(len(rows), 360)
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
                                    "AND HistoryIsCurrent=1 AND HistoryOrigin='Insert' AND HistoryUserID IS NULL;"), '360')
        self.validate_current_schema()
        # An accidental replay is rejected, never treated as an overwrite.
        duplicate = self.sql(f'USE `{self.database}`; START TRANSACTION;\n' + block + '\nCOMMIT;', check=False)
        self.assertNotEqual(duplicate.returncode, 0)
        self.assertEqual(self.value(query), expected)

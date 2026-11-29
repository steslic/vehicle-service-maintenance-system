"""Run current-schema CI coverage; archived execution remains in full discovery."""

from pathlib import Path
import sys
import unittest


TEST_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TEST_DIR))
ARCHIVED_MODULES = {'test_consolidated_build', 'test_historical_migrations'}


def iter_cases(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from iter_cases(item)
        else:
            yield item


def load_current_suite():
    loader = unittest.TestLoader()
    suite = unittest.TestSuite(loader.loadTestsFromName(path.stem)
        for path in sorted(TEST_DIR.glob('test_*.py')) if path.stem not in ARCHIVED_MODULES)
    if loader.errors:
        raise RuntimeError('\n'.join(loader.errors))
    for case in iter_cases(suite):
        if getattr(case, 'fixture_ref', None) is not None:
            raise ValueError('Current CI cannot execute historical fixtures: ' + case.id())
    return suite


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(load_current_suite())
    sys.exit(0 if result.wasSuccessful() else 1)

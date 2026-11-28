# Database versioning cleanup: stages 0 and 1

This record covers preparation and shared-helper extraction only. The fresh-build
cutover and historical-file removal belong to later stages. Review is required
before each repository commit. Stages 0 and 1 were reviewed and approved before
the Stage 1 commit; the historical tag remains a proposal.

## Stage 0: branch and preservation baseline

- Branch: `refactor/simplify-db-versioning`, created directly from refreshed
  `origin/main` at `45ec9e971c46c8d667e8d7461f4fa70723aa481f` on November 28, 2026.
- Base commit: `feat(db): enforce procedure-only operations`.
- `feature/metadata-driven-workflows` remains at
  `6abdc8a39c680c69b3726ceb8006e8b6dc2bdb41`; its additional regression tests were
  not included in this branch.
- Proposed annotated historical tag: `db-migrations-final-2026-11-28`, targeting
  the base SHA above. This is a proposal, not a created or published tag.
- Existing tag `pre-consolidation-2026-11` remains at
  `71696139e84a4e9b69f4baa6f89a6a8d20505561`. It predates the current
  procedure-only interfaces, so it does not replace the proposed final tag.

The independently pinned revision-007 contract defines the preservation target:

| Kind | Count |
| --- | ---: |
| Application, history, security, and context tables | 38 |
| Procedures | 41 |
| Functions | 4 |
| Views | 6 |
| Triggers | 187 |
| Total tracked objects | 276 |

The three version-bookkeeping tables are additional to this inventory. Preserve
all 55 initial application entitlements, native role grants, reference/fixture
data, and temporal snapshots. No SQL definitions or data have changed in stage 1.

## Stage 1: shared validation and current expectations

- `scripts/database.py` owns SQL string quoting; account provisioning no longer
  imports migration execution code.
- `scripts/schema_validation.py` owns normalization, schema fingerprints, object
  comparison, initial-policy validation, and current-contract loading.
- `scripts/migrate.py` retains a compatibility wrapper that explicitly excludes
  its three bookkeeping tables. The shared inspector includes every table by
  default. Existing installation, upgrade, diagnostic, and grant behavior stays
  intact during this stage.
- `sql/schema_contract.json` contains the current object hashes, existing input
  hashes, application entitlements, and native role expectations. It contains no
  SQL definitions, migration ancestry, or per-object version records. Tests
  compare it to the independently pinned historical contract; normal validation
  does not generate or refresh expected hashes from the database being checked.
- The existing installer still uses its numbered contracts until the later
  cutover. Their temporary overlap with the current contract is intentional;
  historical contracts and compatibility wrappers will be removed in later stages.
  The historical-contract equivalence test is transitional: retire it at cutover
  when removing bookkeeping DDL changes the pinned schema input.
- `tests/temporal_contract.py` provides all 17 existing temporal table specs.
  Temporal tests now import this test metadata rather than a migration generator.
  The frozen generator itself is unchanged.
- `tests/test_schema_validation.py` adds contract-integrity, independent-loading,
  normalization, drift-detection, and read-only database validation coverage.

There is no `--validate-only` CLI yet. Stage 1 prepares the reusable implementation;
the runner and CI cutover remain later work. Existing CI test discovery includes
the new tests without a workflow change.

## Validation and review checkpoint

Environment: Python 3.14.2 and MySQL Community Server/client 26.7.0, macOS ARM64.
Database tests use private temporary servers with networking disabled. The initial
sandboxed baseline attempt failed during MySQL initialization before any tests
ran; the baseline and subsequent database checks used broader execution permission
for those disposable servers.

| Check | Result |
| --- | --- |
| Unmodified base: `python3 -B -m unittest discover -s tests -v` | 170 passed in 250.684 seconds |
| Stage 1: `python3 -B -m unittest discover -s tests -p test_schema_validation.py -v` | 10 passed in 5.572 seconds |
| Stage 1: full regression suite | 180 passed in 247.837 seconds |
| Approved Stage 1: targeted pre-commit validation | 10 passed in 5.654 seconds |
| Approved Stage 1: disposable fresh-build and CLI verification | 1 passed in 4.491 seconds; 45 SQL assertions passed |
| Approved Stage 1: full pre-commit regression suite | 180 passed in 248.028 seconds |
| Python syntax | All scripts/tests parse with Python 3.9 syntax |
| Whitespace | `git diff --check` passes |

The explicit disposable build matched all 276 application object fingerprints,
55 initial application entitlements, and three native role policies. A subsequent
`--migrate` succeeded without changing business rows or migration/revision
bookkeeping. A repeated fresh build refused the existing database and preserved
its contents.

The pre-commit review confirms the branch's creation from the Stage 0 base,
unchanged SQL definitions and historical artifacts, preserved utility logic,
and inclusion of only Stage 1 files. Stage 2, tag creation, pushing, merging,
and pull-request creation remain outside this commit's scope.

# Database versioning cleanup: stages 0 through 4

This record covers preparation, shared-helper extraction, and the identity/error
and temporal/build/account test ports. The fresh-build cutover and historical-file removal
belong to later stages. Review is required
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

## Stage 2: identity and error coverage (reviewed and approved)

Stage 2 starts from Stage 1 commit
`1e4679cd2450724069842d6c85a4a5f3424152fe` on
`refactor/simplify-db-versioning`. Stage 2 was reviewed and approved for commit
and for pushing both Stage 1 and Stage 2 to this branch.

Both `ReferenceIdentityTests` and `ErrorHandlingTests` now build the current
procedure-only schema through `DisposableMySQLTestCase`. Their shared setup
requires the current 45 SQL assertions and verified revision installation. Neither
suite selects a historical fixture, build profile, target version, or upgrade path.

`tests/actor_test_support.py` provides registered-user/service setup, procedure
calls, current repair workflows, read-only validation, and full application-row
snapshots. Snapshots include every column of all 38 application tables, including
generated values, structured diagnostics, binary history keys, closed history,
and deletion attribution. Rejected-operation comparisons permit only the expected
new rejection row in AuditLog; existing rows and other application tables remain
unchanged.

Normal application writes use authorized procedures. Deliberate tests of forged
fields, unsupported status transitions, history protection, and duplicate primary
keys use scoped temporary table grants on the disposable server. The helper
requires a previously ungranted user/table pair, reads only already-authorized
metadata columns, and revokes the grants in `finally`. A separate regression
checks native write denial before and after the temporary grant and verifies that
the trigger error is reached while the grant is present. No account privileges or
production SQL files were changed.

The error suite now checks all 38 current identifiers, including
`VSM_RECORD_NOT_FOUND`, and a native duplicate-VIN failure through a current public
procedure. Existing exact SQLSTATE/number/message propagation, real deadlocks,
lock timeouts, warning continuation, retry/outcome classification, logger failure,
transaction rollback, and rejection auditing remain exercised.

### Replacement coverage

| Previous historical-only case | Current-schema replacement |
| --- | --- |
| `test_upgrade_preserves_legacy_rows_and_old_migrations_are_immutable` | `test_existing_database_refusal_preserves_business_audit_and_identity_rows`: preserves all 38 tables across refused rebuild and read-only validation |
| `test_previously_unconstrained_legacy_codes_are_preserved` | `test_custom_reference_codes_remain_usable_and_survive_read_only_validation`: extensible repair/audit codes remain usable and preserved |
| `test_upgrade_preserves_every_existing_data_history_and_audit_value` | `test_failed_operation_preserves_every_existing_data_history_and_audit_value`: existing fixture rows, NULL diagnostic fields, closed/deleted history, and prior rejections survive another failed public operation |
| `test_recreation_retains_trigger_order_security_signatures_and_grants` | `test_current_definitions_trigger_order_security_signatures_and_grants_match_contract`: independently validates all 276 definitions and preserves custom routine grants, signatures, trigger order, security/definers, native role policies, and lack of developer grant authority |

Historical upgrade/checksum mechanics remain covered by the unchanged build and
migration suites during this transition. Relevant original SQL acceptance cases
map to the ported tests as follows; the complete acceptance map remains later work:

| Acceptance cases | Ported coverage |
| --- | --- |
| T-25 | Unmapped login/invalid actor, host mapping, and forged service context fail closed |
| T-27, T-55 | Native manager-only decision gate and trigger-level actor impersonation rejection |
| T-31 | Native completion denial for advisors; delegated roles cannot escalate person permissions |
| T-57 | Creator and premature completion metadata cannot be forged, even after accidental direct grants |
| T-26 | Late completion fault and insufficient inventory roll back business, context, temporal, and success-audit changes |
| T-35, T-36 | Native duplicate-primary-key and public duplicate-VIN errors retain original diagnostics |
| T-37 | Required fields and numeric error classification remain enforced independently of human message text |
| T-48 | Rejected requests preserve exact diagnostics, responsible person, actual session, and rollback outcome |

The temporal suite remains on its existing fixture. Its repair helper was moved
unchanged to `Version006TestCase`, and its helper binding was updated so it does
not accidentally call newly added procedures unavailable in v006. This is a
compatibility adjustment only; Stage 3's temporal port has not begun.

### Stage 2 validation

An initial run exposed a test-helper metadata permission error: it queried the
protected `mysql.tables_priv.Table_priv` column. The helper now uses its existing
User/Host/Db/Table_name reads and refuses pre-existing direct table grants. No
additional metadata authority was granted to resolve the failure.

| Check | Result |
| --- | --- |
| Current identity suite | 23 passed in 36.642 seconds |
| Current error suite, including public native-constraint diagnostics | 20 passed in 30.602 seconds |
| Stronger late-completion audit rollback assertion | 1 passed in 5.568 seconds |
| Stronger error rollback/data-preservation assertions | 2 passed in 7.577 seconds |
| Full Python suite against final Stage 2 assertions | 181 passed in 274.838 seconds |
| Python syntax and whitespace | All scripts/tests parse with Python 3.9 syntax; `git diff --check` passes |
| Production SQL, scripts, historical migration files, and CI | Unchanged |

The Stage 2 commit-and-push authorization did not include Stage 3, merging, or
pull-request creation.

## Stage 3: temporal coverage (reviewed and approved)

Stage 3 starts from Stage 2 commit
`c56bfecd639e73ac6180fceadbc62c5f9cdf1eda` on
`refactor/simplify-db-versioning`. Stage 3 was reviewed and approved for commit
and push. Stage 4 requires separate approval.

`TemporalHistoryTests` now uses `RegisteredActorMixin` and
`DisposableMySQLTestCase`, with the same current fresh build and 45 SQL assertions
as the identity/error suites. It does not select historical fixtures, target
versions, migration commands, or generators. The existing 17-table temporal
contract remains unchanged.

Normal customer, vehicle, technician, part, appointment, repair, and invoice-line
workflows use current authorized procedures and database-assigned identifiers.
Reference/security-policy maintenance continues to use the existing physical
maintenance account and verifies NULL person attribution plus the actual login.

The port preserves the original temporal assertions and strengthens these areas:

- Every source column's type, collation, and initial snapshot payload is compared
  across all 17 mirrored tables. Initial snapshots retain version 1 and unknown
  actor, valid-from, operation context, and start-event fields without inventing
  historical events.
- Case-only and NULL changes produce the expected changed attributes, successive
  versions share exact validity boundaries, and no-op procedures leave all 38
  application tables unchanged.
- Public procedures generate protected contexts shared by history and events;
  caller-supplied contexts and clocks cannot forge attribution. Direct statements
  under accidental grants retain their separate NULL-context behavior. Customer
  successes remain temporal-only, without redundant generic AuditLog rows.
- Public creation/history faults, a fault after successor history insertion, and
  a late multi-table repair fault roll back every existing application/history row
  and context. Only one new rejection may append to AuditLog.
- Direct-statement transaction rollback and the audit reader's preservation of
  caller-owned transactions remain tested under scoped grants. Public mutation
  procedures continue to own their own transactions; those distinct semantics
  are not conflated.
- Concurrent public procedure updates and the original explicit row-lock scenario
  both verify serialized history versions. The direct row-lock test uses a scoped
  grant, which is revoked before checking ordinary write denial again.
- History/event INSERT, UPDATE, and DELETE protections survive accidental grants;
  protected context tables and the private temporal writer remain inaccessible.
  Unregistered logins cannot acquire person authority through a business-table
  grant or forged session variable.
- Audit payloads, identity filters, keyset cursors, and invalid/unauthorized reader
  calls remain covered. The 300-row indexed-pagination fixture now uses current
  customer procedures instead of bulk direct application DML.

### Temporal coverage mapping

| Previous case or behavior | Current coverage |
| --- | --- |
| Original 17-table snapshot comparison | Same test, now on current fixtures, with explicit version/NULL provenance checks |
| Direct insert identity/clock check | Current public insert retains verified attribution and real UTC clock; a separate accidental-grant test preserves direct NULL-context behavior |
| Direct update concurrency | Public procedure concurrency plus a separate scoped-grant test retaining the explicit lock-held ordering scenario |
| Direct transaction rollback and reader transaction ownership | Same invariants under scoped test grants; public create/update and late-repair fault tests separately verify procedure-owned rollback |
| `test_upgrade_from_version_four_preserves_all_business_and_generic_audit_rows` | `test_read_only_validation_and_refused_rebuild_preserve_history_and_generic_audit`: all 38 tables, closed/deleted history, and existing audit rows survive read-only validation and refused rebuild |
| Upgrade case's unrelated-table grant must not imply audit access | `test_audit_reader_is_not_implied_by_unrelated_table_read`: a customer reader receives neither audit procedure EXECUTE nor audit view SELECT |
| Delete attribution and primary-key reuse | Current invoice-line delete procedure records the verified closing actor/context; scoped grants retain the lower-level reused-key version invariant |
| History tampering and forged context | Native denial before/after scoped fault grants, exact protected-history errors, blocked private writers/context tables, and unchanged application snapshots |

The temporal suite contains 24 tests, replacing the 20 historical-fixture tests
without dropping their functional intent. The transitional
`Version006TestCase.open_repair` helper is now unused and removed. Historical
fixture support for build/account/consolidation suites remains for Stage 4;
their tests, production SQL/scripts, historical files, and CI are unchanged.

### Stage 3 validation

The first temporal run exposed two incorrect new test assertions expecting
generic AuditLog success rows for customer inserts. The existing implementation
intentionally records customer changes in temporal history without duplicating
them in AuditLog. The assertions now validate history/event identity and context
directly and assert the absence of redundant generic customer audit rows. No
production change was needed.

| Check | Result |
| --- | --- |
| Current temporal suite | 24 passed in 46.704 seconds |
| Full Python suite | 185 passed in 271.040 seconds |
| Python syntax and whitespace | All scripts/tests parse with Python 3.9 syntax; `git diff --check` passes |
| Production SQL/scripts, historical files, and CI | Unchanged |

The Stage 3 commit-and-push authorization did not include Stage 4, merging, or
pull-request creation.

## Stage 4: current account/build coverage and acceptance handoff (reviewed)

Stage 4 starts from Stage 3 commit
`b38b6f6928dfe13ca15c505a628d5044f0497657` on
`refactor/simplify-db-versioning`. The user reviewed and authorized the Stage 4
commit and push with message
`test(db): preserve build and security coverage on current schema`.
Stage 5 requires separate approval.

`SafeBuildTests`, `BuildAccountTests`, and `BinaryLoggingBuildTests` now use
current checkout fixtures through `CurrentBuildTestCase`. They do not select
historical profiles, target versions, or migration execution. Current fresh builds
retain administrator principal inspection, optional demo provisioning, developer
object ownership, procedure-only native permissions, and the 45 SQL assertions.

`tests/current_build_support.py` contains inspection helpers and deliberate fault
candidate handling. Fault inputs are changed only in disposable checkouts. The
helper updates the candidate's input checksum and child-contract digest while
preserving every deployed object fingerprint, parent contract, entitlement, and
native role expectation. It also updates the candidate's unversioned input hash;
it never disables schema/security validation or derives expected object hashes
from the database being tested. Remove the numbered-contract bridge at Stage 5.

The safe-build suite covers existing-data refusal, explicit development reset,
protected-name refusal, SQL/assertion fail-fast behavior, missing inputs before
reset, direct-SOURCE/database-create guards, principal collision refusal before
creation/reset, clean-clone logs from another directory, server preflight, manifest
order/nested SOURCE, installation without historical SQL, deployed-object drift,
interrupted-build retention/no replay, and reproducible current fixture payloads.

Account tests retain wrong-password/no-fallback behavior, separate developer/admin
identities, root refusal, exact escaped schema scopes, protected privilege metadata,
denied account/global/foreign-definer operations, setup-account identity rejection,
and explicit administrator CLI provisioning. They additionally verify:

- Administrator collision inspection is required for every current fresh build,
  including builds without demo accounts. The old v002 no-admin exception remains
  historical behavior rather than a current-installation expectation.
- Custom developer accounts own the definitions they build. Another developer
  cannot silently validate hidden routine bodies or acquire SHOW_ROUTINE authority.
- Read-only current validation preserves application data and explicitly granted
  EXECUTE/ALTER ROUTINE rights, including pre-existing recipient grant options.
- Demo provisioning failure leaves partial database/principal state available for
  inspection, refuses implicit replay, and grants no authority to the developer.
- Binary-logging routine creation still requires the administrator-approved server
  setting, with no privileged fallback.

### Consolidation coverage transferred to current tests

The historical consolidation suite remains until its later retirement; current
coverage no longer depends on it for these properties:

| Historical consolidation concern | Current equivalent |
| --- | --- |
| Object definitions/security and tagged equivalence | Current schema validation and error-contract tests compare all 276 pinned definitions, signatures, trigger order, native policies, and developer definers |
| Full fixture and native JSON payload fidelity | `SafeBuildTests.test_current_builds_reproduce_fixture_payloads_and_native_json_types` compares all 38 tables and native JSON types across two fresh builds |
| Runtime observation clocks | Only the declared fixture-clock anchor and snapshot observation fields are normalized; business dates, quantities, amounts, keys, payloads, and provenance remain compared |
| Historical SQL independence | `test_current_fresh_build_does_not_require_historical_sql` removes historical SQL from the private checkout before building |
| Clean-clone logs and source revision | `test_clean_clone_build_from_another_directory_has_revision_and_test_log` |
| SQL failure, assertion gate, manifest/nested SOURCE, and missing inputs | Current safe-build failure tests, including a sentinel after the assertion gate |
| Wrong final object and partial/interrupted installation | Current drift and interruption tests retain the database and refuse normal rebuild/replay |
| Principal collision, bad admin before reset, failed grants | Current build/account tests preserve principals/data and prohibit developer escalation |
| Historical conditional existing-role reader grants | Superseded by current collision refusal; current role-policy contracts and unrelated-reader tests enforce the present authorization model |
| Migration coverage/provenance, upgrades, future migrations, frozen generators | Retained as migration-only regressions until the runner/history machinery is removed; these are not current-build requirements |

Fourteen migration-mechanics cases and four migration-account cases were moved
unchanged into `tests/test_historical_migrations.py`, using explicitly historical
fixtures. Their method ASTs were compared to the Stage 3 versions. This isolates
temporary migration-only coverage while preserving it until Stage 6; it adds no
historical SQL copy or second execution runner. Build/account safety tests use
the current implementation independently of that module. The existing
`tests/test_consolidated_build.py` comparison suite is unchanged.

### Complete legacy acceptance map

`tests/acceptance_coverage.json` maps every original SQL site to named current
database tests:

- 66 result assertions, including the optional T-49 native privilege check;
- 22 success setup calls that historically recorded a row only on failure;
- all six manual T-11 real-login permission cases.

`tests/test_acceptance_coverage.py` checks completeness against all 88 SQL sites
and verifies that every mapped target exists, is discoverable, is not skipped,
and uses current fixtures/profiles. Retire only its historical-source comparison
when legacy SQL is removed in Stage 6; retain the current-target integrity check.
The map includes explicit adaptations for verified identity, numeric diagnostics,
structured rejection auditing, current fixture data, and deliberate direct grants.

`tests/test_acceptance.py` fills the gaps in current coverage identified by that
audit. Its 18 tests use authoritative report queries with controlled current API
fixtures and exercise:

- All six reports, including completed-only repair history/common repairs, idle
  technicians, strict low-stock thresholds, and captured-price revenue after prices
  change.
- Appointment durations 0/1/1440/1441, vehicle-only/technician-only overlap, the
  one-minute overlap and exact back-to-back boundary, and vehicle ownership.
- Parent/creator/key immutability, native FK/line-total constraints, finalized
  invoice/estimate guards, and append-only audit protection after accidental grants.
- Two-part completion with exactly five correlated generic audit rows, captured
  costs/prices, stock decrements, terminal repair/appointment protection, and a
  second assigned technician's own native login/person attribution.
- Exact-stock-to-zero completion, invalid zero/negative duplicate part quantities,
  insufficient stock and a later-part failure, with complete row/history rollback
  and exactly one correctly attributed rejection.
- Parent workflow prerequisites, direct completion-entry protection, reschedule
  identity/context (including the direct NULL-context boundary), invoice no-ops,
  draft-line auditing, and required/recorded inventory adjustment reasons.
- Technician filtered reads and base-table denial, plus the six existing real-login
  permission cases in the current safe-build suite.

No business/security test was replaced solely by a native permission error when
its intent was to reach a deeper invariant. Scoped disposable grants retain those
checks and are revoked in `finally`; normal application operations use procedures.

### Stage 4 validation

Initial targeted runs found two test-harness issues. Fixture comparisons needed
to account for file 06's build-relative clock in addition to history observation
times. The helper now normalizes only those declared values while retaining the
native JSON-type comparison. Custom-definer cleanup also needed to drop its
private database before DROP USER, because MySQL correctly protects referenced
definer accounts. Neither fix changed production SQL, account authority, or data.

| Check | Result |
| --- | --- |
| Current safe-build suite | 19 passed in 26.617 seconds |
| Current account/binary-logging suite | 14 passed in 23.166 seconds |
| Current acceptance replacements | 18 passed in 48.656 seconds |
| Acceptance map completeness/current-target checks | 2 passed in 0.029 seconds |
| Isolated unchanged historical regressions | 18 passed in 31.072 seconds |
| Full Python suite (`python3 -B -m unittest discover -s tests -v`) | 214 passed in 342.917 seconds |
| Python 3.9 syntax, whitespace, and exact eight-file change scope | Passed; no staged files or project commits |
| Production SQL/scripts, historical SQL/contracts, and CI | Unchanged |

Stage 5's fresh-only runner/schema cutover and Stage 6's historical removal have
not begun. Stage 4 commit and push are authorized; later stages, merging, and
pull-request creation remain outside this authorization.

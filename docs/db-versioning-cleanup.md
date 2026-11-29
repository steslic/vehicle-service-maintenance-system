# Database versioning cleanup: stages 0 through 6

This record covers preparation, shared-helper extraction, identity/error and
temporal/build/account test ports, the fresh-build cutover, and retirement of the
historical migration infrastructure. Review is required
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

At the Stage 4 checkpoint, Stage 5's fresh-only cutover and Stage 6's historical
removal had not begun. Stage 4 commit and push are authorized; later stages, merging, and
pull-request creation remain outside this authorization.

## Stage 5: fresh-only build and read-only validation (reviewed)

Stage 5 starts from reviewed Stage 4 commit
`17adbb8ea44babcf64494cba503b262d11cda729` on
`refactor/simplify-db-versioning`. The user reviewed the implementation and
additional verification below, then authorized its commit and push with message
`refactor(db): simplify database build and remove version bookkeeping`.
Stage 6, merging, and tag creation require separate approval.

### Current execution path

`scripts/build.py` now imports only shared database helpers and current schema
validation. The fresh-build path reads the eight authoritative SQL files and
`sql/schema_contract.json`, validates the complete manifest and pinned inputs
before DDL, and creates a new database. It does not import or invoke migration
execution, numbered contracts, coverage registration, or object-version writes.

The runner preserves the reviewed phases: create tables, create explicit indexes,
add foreign keys, install routines/views, load fixtures and initial temporal
snapshots, install triggers, optionally provision demo principals as administrator,
and execute the 45 SQL assertions. Indexes precede foreign keys so MySQL retains
the exact reviewed definitions rather than creating redundant implicit indexes.
The build then validates all 276 object fingerprints, developer definers, and 55
initial application entitlements. The optional native roles retain their existing
procedure-only grants, verified by the unchanged authorization expectations.

`sql/01_schema.sql` removes only the three bookkeeping tables:
`schema_migrations`, `schema_object_versions`, and `schema_revisions`. The
application-table/foreign-key section is byte-identical to Stage 4. The current
contract changes only the input hash for file 01: all object fingerprints,
native-role policies, initial entitlements, and other input hashes are unchanged.
`sql/build.sql` lists only the current inputs and retains its direct-SOURCE refusal.

Existing databases are refused by default. An explicit `--dev-reset` still applies
only to a `vsm_dev_*` name. Every input, environment, and principal/admin check
precedes reset. Phase boundaries must be complete and ordered. Authority preflight
checks the developer's direct schema-owner rights and, with demo provisioning,
the administrator's account/role and delegable SELECT/EXECUTE rights. A build
advisory lock serializes cooperating creators/resets, and
CREATE DATABASE without IF NOT EXISTS guards other concurrent creators. SQL/client
execution remains fail-fast, with no force or reconnect. Failure/interruption
retains the partial database and logs; normal invocation refuses to replay it.

The separate administrator is used only for the existing User/Host collision
inspection and optional demo provisioning. Developer passwords are never reused
for that connection. No developer GRANT OPTION, global privilege, account
provisioning, foreign-definer fallback, or temporary migration authority is added.

### Commands and validation semantics

Provision the two restricted accounts using the existing explicit setup utility,
then build a new selected database:

```bash
python3 -B scripts/build.py --mysql /usr/local/mysql/bin/mysql \
    --socket "$DEV_SOCKET" --database "$VSM_DATABASE" -u vsm_developer -p --admin-password
```

`--with-demo-accounts` remains optional. The server-wide fixture account/role names
must be unused, including for builds without demo provisioning. Builds with demo
accounts preserve the same 45 PASS assertions.

Validate an existing database with its original developer identity:

```bash
python3 -B scripts/build.py --mysql /usr/local/mysql/bin/mysql \
    --socket "$DEV_SOCKET" --database "$VSM_DATABASE" -u vsm_developer -p --validate-only
```

`--validate-only` uses no administrative connection/password, no build lock, and
no SQL-file execution. After connection preflight it sets the session to read-only
transactions and inspects all deployed definitions, signatures, trigger order,
constraints/indexes, routine security, and definers. It compares the reviewed
contract without rewriting it or deriving replacement expectations from the live
database. Extra objects, including old bookkeeping table names, fail validation;
they are never silently excluded or removed. Hidden routine definitions fail
closed with no privileged fallback.

Validation preserves all rows, temporal history, audit events, principals,
routine grants, and live administrator-managed application policy. Exact initial
entitlements are checked during fresh builds, not imposed on a live database.
Validation does not run the data-changing SQL assertion suite. Creation-specific
preflight requirements (writable server, durable-write setting, trusted function
creators under binary logging) remain mandatory for builds and are unnecessary
for read-only inspection. The remaining connection/version/SQL-mode checks stay
in place. Missing databases are refused without creating them.

`--validate-only` cannot combine with `--dev-reset`, `--with-demo-accounts`, or an
admin password prompt. The removed `--migrate`, `--baseline`, `--target-version`,
and `--build-profile` options fail argument parsing before connecting or changing
data. Historical execution is available from its historical Git checkout rather
than this current entry point. No existing database was converted during this
stage. The README's opening notice records the cutover; full guide/demo
reconciliation remains Stage 7.

### Test and CI handoff

- Current actor/build helpers use `CURRENT SCHEMA: VERIFIED (276 objects)`, inspect
  every table without bookkeeping exclusions, and change fault-candidate hashes
  only in the disposable unversioned contract. The Stage 4 numbered-contract
  bridge has been removed.
- Procedure tests replace revision/coverage registration with the exact current
  inventory and preserved definer/authorization checks. The previous no-op upgrade
  becomes CLI read-only validation with complete data preservation. Provenance-row
  forgery becomes extra-object detection, including all three retired metadata
  names. Wrong routine, private diagnostic-helper, index, security-input,
  assertion-input, principal-collision, and reset guards remain covered.
- Two migration-only tests (historical upgrade preservation and one-time future
  migration execution) are preserved unchanged under
  `HistoricalCurrentRevisionMigrationTests`, pinned to the Stage 4 Git checkout.
  The other 18 isolated historical cases and the 21 v006 comparison tests remain
  until Stage 6. No business/security test was dropped.
- `tests/test_current_build_cli.py` adds 14 disposable integration tests covering
  history-free installation/validation, removed flags, read-only data/security
  preservation, no SQL/assertion execution, missing databases, invalid combinations,
  drift and changed definers, read-only server settings, build-lock independence,
  and malformed/missing inputs before reset. The review adds reversed phase
  boundaries, missing CREATE/INDEX/REFERENCES/TRIGGER, and role-only builder rights
  before reset. An additional case in the account suite checks validation with
  binary logging enabled and function creation off.
- Schema-contract tests compare the unchanged 276 fingerprints and permissions to
  independent pinned Git evidence. They intentionally permit only the reviewed
  file-01 input-hash difference. Current validation tests no longer exclude or
  expect bookkeeping tables. The complete legacy acceptance map remains intact.
- GitHub Actions now validates the current manifest and unversioned contract,
  then runs `python3 -B tests/current_suite.py`. This automatically includes every
  current test module while excluding only the two archived execution suites.
  The loader rejects historical fixtures in current CI, and a coverage check
  verifies that every mapped business/security target remains scheduled. Shared
  harness import no longer reads the migration directory. The pinned MySQL/Python
  setup and full checkout remain for independent, read-only source evidence.
  Hosted CI execution awaits a separately approved commit/push. Full manual
  unittest discovery still runs the 41 archived regressions until Stage 6.

### Stage 5 file scope and validation

Modified production/current inputs:
`scripts/build.py`, `scripts/database.py`, `scripts/schema_validation.py`, `scripts/accounts.py`,
`sql/01_schema.sql`, `sql/build.sql`, `sql/schema_contract.json`.

Modified verification/support:
`.github/workflows/database-ci.yml`, `tests/actor_test_support.py`,
`tests/current_build_support.py`, `tests/test_build_accounts.py`,
`tests/test_historical_migrations.py`, `tests/test_procedure_operations.py`,
`tests/test_schema_validation.py`, `tests/mysql_test_support.py`.
New: `tests/test_current_build_cli.py`, `tests/current_suite.py`,
`tests/test_current_suite.py`, `tests/test_build_preflight.py`.

Documentation: the README cutover notice and this review record. Historical SQL,
numbered contracts, old runner modules, generators, and the existing consolidation
suite remain unchanged. Their deletion belongs to Stage 6.

Initial implementation validation, before the additional review fixes below:

| Check | Result |
| --- | --- |
| Current safe-build suite | 19 passed in 22.771 seconds |
| Schema-contract/validation suite | 10 passed in 6.644 seconds |
| New current CLI suite | 11 passed in 25.680 seconds |
| Current procedure/build-security suite | 43 passed in 61.447 seconds |
| Account/binary-logging suite | 15 passed in 25.133 seconds |
| Complete acceptance-map checks | 2 passed in 0.031 seconds |
| Historical migration regressions | 20 passed in 33.756 seconds |
| Full Python suite (`python3 -B -m unittest discover -s tests -v`) | 226 passed in 374.531 seconds |
| All 276 object hashes, native policies, 55 entitlements, and application DDL | Unchanged |
| Historical SQL/contracts/runners/generators | Unchanged |
| Python 3.9 syntax, current CI preflight, and whitespace | Passed |
| Initial implementation scope (before the additional review below) | 16 intended files; unchanged Stage 4 HEAD; nothing staged or committed |

### Additional Stage 5 requirements review

The user requested a second review before authorizing a commit. Comparing with
Stage 4 HEAD `17adbb8ea44babcf64494cba503b262d11cda729` using
`git diff --numstat HEAD -- scripts/build.py` shows **143 added lines and 182
removed lines**, not a one-line change. The complete fresh-only implementation is
in `load_inputs()`, `install()`, and `main()` in that file. Only shared current
inspection/execution/account helpers are imported. No old installer delegates
the current path. The authority check is in `scripts/accounts.py`.

| Requirement | Review evidence |
| --- | --- |
| Fresh builds independent of historical execution | Exact eight-file manifest; current contract only; a disposable build/validation test removes all historical SQL, contracts, runners, and generators first |
| Removed upgrade flags | `--migrate`, `--baseline`, `--target-version`, and `--build-profile` fail argument parsing with exit 2 before connecting |
| No bookkeeping tables | New builds have exactly 38 base tables and all 276 current application objects; old metadata names fail validation as extra objects |
| Existing-data/reset protection | Default refusal; development-only names; input hashes, complete/ordered phases, environment, credentials, principal collisions, owner/admin privileges, and build lock checked before DROP |
| Read-only validation | Separate branch/session read-only setting; no admin, SQL execution, fixture tests, grants, policy reset, or metadata writes; complete data/history/audit/grant preservation tests |
| Fail-fast SQL | `--skip-force`, `--skip-reconnect`; stopped mysql process propagates failure/nonzero exit; same-file/later-file/assertion-gate sentinel checks retained |
| Demo accounts and native roles | Separate admin provisioning; unchanged SQL/role expectations; real-login tests and every API's native/application gates retained |
| Current tests/CI independent of historical behavior | Current CI loader includes all current modules and every acceptance target, rejects archived fixtures, and excludes the 41 archived execution cases without deleting them |

The review found and fixed these issues:

1. **Missing authority preflight:** a new negative test revoked developer CREATE.
   The previous Stage 5 runner dropped the private sentinel database before
   CREATE failed with error 1044. A separate disposable check of the committed
   Stage 4 implementation reproduced the same loss, so this gap predates Stage 5.
   The current runner now checks the existing owner privileges before any reset;
   regressions cover CREATE, INDEX, REFERENCES, and TRIGGER separately.
2. **Phase ordering:** the initial Stage 5 check counted each boundary but did not
   verify their order. Reversed boundaries now fail preflight, preserving the
   sentinel database even when the disposable candidate's input hash is pinned.
3. **CI handoff:** the first Stage 5 workflow still executed archived migrations
   through full discovery, and shared harness import scanned the current migration
   directory. Current CI is now separated from those suites, with an acceptance
   completeness guard; the harness imports successfully without historical files.
   This changes CI execution, not the deferred Stage 6 deletion scope. Static
   comparisons with historical source/Git evidence remain read-only preservation
   checks and do not execute migration behavior.

The new grant checks exposed two intermediate failures during review. MySQL emits
comma-separated dynamic privileges without necessarily adding spaces; parsing now
handles that format. A builder with CREATE available only through an active role
passed an effective-grant check but later failed a definer view with error 1356.
The same view failure was independently reproduced on Stage 4. The corrected
preflight checks the named owner's direct rights, using an explicit account in
SHOW GRANTS because CURRENT_USER expands active roles on the pinned server. That
configuration is now refused before reset rather than broadening permissions or
changing production SQL. The regression verifies retention of the original data.
Application demo roles and the supported directly provisioned builders are intact.

Additional security checks cover partial global revocations, static ALL PRIVILEGES
not implying dynamic ROLE_ADMIN, and required existing GRANT OPTION for demo
delegation. No check grants privileges or repairs an account automatically.

| Review validation | Result |
| --- | --- |
| Updated CLI/reset/validation regressions | 14 passed in 23.549 seconds |
| Privilege-preflight edge cases | 3 passed |
| CI coverage/historical-file independence guards | 2 passed in 0.070 seconds |
| Supported account/demo/security targeted suite | 15 passed in 25.379 seconds; final CI/full runs below repeat it with the final guard |
| Stage 4 permission-loss baseline probe | Reproduced error 1044 after DROP on a private instance; predates Stage 5 |
| Stage 4 role-only builder baseline probe | Reproduced definer-view error 1356 on a private instance; predates Stage 5 |
| Current CI command (193 current cases) | 193 passed in 320.057 seconds (local execution of the workflow command) |
| Full unittest discovery (234 cases, including 41 archived cases) | 234 passed in 405.135 seconds; no failures or skips |

Final syntax/CI preflight and whitespace checks pass. All 276 application object
fingerprints, 55 initial entitlements, native role policies, and the complete
application DDL remain unchanged. The final full suite repeats all account,
demo-role, identity, error, rollback, audit, and temporal cases with the completed
guard. Hosted GitHub Actions was not run during this local verification.

These review fixes expand the Stage 5 change scope to 21 files. Historical SQL,
numbered contracts, old execution modules/generators, and the archived consolidation
suite remain unchanged. At this review checkpoint, no Stage 6 deletion, project
commit, push, tag, merge, or pull request had occurred.

The user subsequently approved the Stage 5 commit and push. Do not begin
historical deletion or any other Stage 6 work without separate approval.

## Stage 6: retired migration infrastructure removal (reviewed)

Stage 6 starts from Stage 5 commit
`4473a14a5285a3bf06c70b89288eafddcd810806` on
`refactor/simplify-db-versioning`. After reviewing the implementation and
validation below, the user authorized its commit and push with message
`refactor(db): remove legacy migrations and obsolete tooling`.
Merging, tag creation, and Stage 7 require separate approval.

### Removed paths

The following 26 obsolete files are removed from the current checkout:

| Area | Exact files |
| --- | --- |
| History registry DDL | `sql/09_schema_migrations.sql` |
| Historical migration SQL | `sql/migrations/001_baseline.sql`, `002_customer_name_index.sql`, `003_indicator_values.sql`, `004_session_identity_and_provenance.sql`, `005_temporal_history.sql`, `006_standardized_error_handling.sql` (all under `sql/migrations/`) |
| Historical baseline metadata | `sql/migrations/baseline.json` |
| Legacy source copies | `sql/legacy/v001/01_schema.sql`, `02_indexes.sql`, `03_views_reports.sql`, `04_procedures.sql`, `05_triggers_roles.sql`, `06_sample_data.sql`, `07_tests.sql`, `08_demo_accounts.sql` (all under `sql/legacy/v001/`) |
| Numbered consolidated contracts | `sql/consolidated/006_baseline.json`, `sql/consolidated/007_procedure_only.json` |
| Old execution/installation modules | `scripts/migrate.py`, `scripts/consolidated_baseline.py` |
| Frozen SQL generators | `scripts/generate_temporal_history.py`, `scripts/generate_standardized_errors.py` |
| Archived execution suites | `tests/test_historical_migrations.py`, `tests/test_consolidated_build.py` |
| Transitional CI selection | `tests/current_suite.py`, `tests/test_current_suite.py` |

The empty `sql/migrations`, `sql/legacy/v001`, `sql/legacy`, and
`sql/consolidated` directories are removed as well. Historical sources remain
available through Git, including the complete Stage 5 tree at `4473a14` and the
last migration-enabled branch implementation at `17adbb8`. No history is rewritten.
The Stage 0 historical release tag remains a proposal; no tag is created or pushed.

### Current metadata and shared-helper cleanup

Two metadata modules move from `scripts/` to `tests/`:

- `scripts/error_contract.py` becomes `tests/error_contract.py`. All 38 current
  numeric identifiers/classes, including 53007, are retained in one dictionary.
  The unused message-to-identifier conversion recipes and historical generator
  functions are removed. Current SQL classification and message-independence tests
  remain unchanged.
- `scripts/operation_contract.py` becomes `tests/operation_contract.py`. All 29
  procedure parameter/role specifications remain exact. The separate one-error
  addition is merged into the complete error expectation dictionary above.
  Neither module contains executable SQL or a SQL generator.

The current runtime now consists of four files: `scripts/build.py`,
`scripts/database.py`, `scripts/accounts.py`, and `scripts/schema_validation.py`.
The build runner and database execution helper are unchanged from Stage 5.
The authoritative SQL 01–08, `sql/build.sql`, `sql/schema_contract.json`, and
`sql/demo.sql` are byte-identical to the approved Stage 5 versions.

`scripts/accounts.py` removes the obsolete `--legacy-routine-inspection` option
and bootstrap parameter that could grant SHOW_ROUTINE. Its now-unneeded version
probe is removed. Current bootstrap, developer provisioning, narrow metadata
reads, preflight checks, and account/role separation remain intact. A new CLI
guard proves that the retired option is rejected before prompting or connecting;
the account security suite also checks that the admin has no SHOW_ROUTINE grant.

`scripts/schema_validation.py` removes unused administrative inspection fallback
arguments and table-exclusion hooks. It inspects every table and all current
objects through the developer connection. Hidden definitions still fail closed;
extra objects, including old metadata names, still fail validation. Fingerprint
normalization, expected hashes, signatures, trigger ordering, and definer checks
are unchanged.

`tests/mysql_test_support.py` always copies current sources. It no longer archives
old Git checkouts, chooses profiles, injects upgrade flags, requests legacy
inspection privileges, or provides migration-history/adoption/file helpers. Its
unused 13-table snapshot helper (which omitted diagnostic columns) is removed;
all active preservation checks already use the complete 38-table snapshot.
Private server startup, UTC, root bootstrap/lock, restricted account scopes,
credentials, fail-fast SQL, and cleanup remain intact.

### Coverage and CI after retirement

All meaningful current business, authorization, actor, error/diagnostic, rollback,
auditing, temporal, build, and account-security tests remain. The 41 archived
execution cases are retired after their current equivalents were established in
Stages 2–5. The obsolete historical-file immutability case is retired with its
subjects; no current behavior assertion is removed with it.

Current preservation checks replace the remaining transitional dependencies:

- Contract validation checks the 276 current objects, 55 initial entitlements,
  and current permission expectations without loading an old Git contract.
- Temporal metadata validation covers all 17 mirrored history tables and their
  current schema inventory without reading the retired generator. The full
  database temporal tests still validate columns, snapshots, versions, events,
  provenance, immutability, concurrency, and rollback.
- `tests/acceptance_coverage.json` is unchanged: 66 result assertions, 22 setup
  calls, and all six real-login cases retain the same current test targets. Its
  source-completeness check against deleted SQL becomes a metadata-integrity
  check. Target-discoverability checks remain, and the previous CI coverage guard
  now proves that full unittest discovery schedules every mapped target without
  duplicate or skipped cases.
- The shared-harness import check moves from the retired selector test to
  `tests/test_schema_validation.py`; it still runs from a minimal source tree.
- The minimal runtime integration case now builds with demo accounts and validates
  using only four current Python files and the ten required SQL/contract inputs.
  It does not reconstruct, read, or execute historical SQL or generated copies.
- Default build, missing-input, assertion/SQL failure, protected-name/refused
  rebuild, interruption, drift, role/principal collision, bad credentials,
  developer/admin privilege checks, and reproducible fixture/native JSON tests
  remain. Negative tests still explicitly reject retired CLI options and old
  metadata names; these strings are safeguards rather than execution machinery.

GitHub Actions returns to `python3 -B -m unittest discover -s tests -v`, covering
the entire current suite without exclusions or a custom selector. Checkout depth
is two, sufficient for the existing parent-commit whitespace check; no historical
fixtures or ancestor SQL are required. MySQL/Python pins and restricted disposable
server execution are unchanged. Hosted CI execution requires a separately approved
commit/push.

The count changes from 234 full-discovery cases at Stage 5 to 193 current cases:
41 archived execution cases and one historical-file-only case retire, and one
account-option rejection case is added. Existing selector guards are relocated,
and source-dependent comparisons are replaced with current checks. The count
matches Stage 5's current CI count while eliminating its historical dependencies.

### Stage 6 review scope and validation

In addition to the removals/relocations above, modified files are:
`.github/workflows/database-ci.yml`, `scripts/accounts.py`,
`scripts/schema_validation.py`, `tests/actor_test_support.py`,
`tests/current_build_support.py`, `tests/mysql_test_support.py`,
`tests/test_acceptance_coverage.py`, `tests/test_build.py`,
`tests/test_build_accounts.py`, `tests/test_current_build_cli.py`,
`tests/test_procedure_operations.py`, `tests/test_schema_validation.py`,
`README.md`, and this review record. The README opening notice records removal;
comprehensive guide/link/demo reconciliation remains Stage 7.

| Check | Result |
| --- | --- |
| Current schema/metadata/account-helper tests | 12 passed in 6.763 seconds |
| Current CLI/reset/minimal fresh demo build/read-only validation | 14 passed in 24.849 seconds |
| Acceptance map integrity/target/full-discovery guards | 3 passed in 0.031 seconds |
| Privilege preflight regressions | 3 passed |
| Full current unittest suite / local CI command | 193 passed in 285.787 seconds; no failures, errors, or skips |
| Authoritative SQL, current schema contract, all 276 expected object hashes, and 55 entitlements | Unchanged |
| Acceptance map, 17 temporal specs, 38 error identifiers, 29 operation specs | Unchanged values/coverage |
| Python 3.9 syntax, current manifest/contract preflight, dependency scan, and whitespace | Passed |
| Final review scope | 44 changed paths: 26 retirements, two metadata relocations, and 14 modifications; unchanged Stage 5 HEAD; nothing staged |

The complete run repeats fresh builds with all 45 SQL assertions, all current
authorization and account tests, identity/error diagnostics and transaction
rollback, all temporal/audit tests, and validation/refused-rebuild preservation.
No Stage 6 test failure was observed. Hosted Actions has not run; this is the
local execution of its full discovery command.

Stage 6 commit and push are approved. Do not merge, create a tag, or start
Stage 7 without separate approval.

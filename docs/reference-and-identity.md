# Reference values, session identity, and provenance

The current schema uses `IndicatorValue` for coded reference data, verified
`DatabasePrincipal` mappings for identity, and protected operation context for
attribution. Definitions are in [01_schema.sql](../sql/01_schema.sql),
[04_procedures.sql](../sql/04_procedures.sql), and
[05_triggers_roles.sql](../sql/05_triggers_roles.sql); current reference/fixture
values are in [06_sample_data.sql](../sql/06_sample_data.sql).

## Coded domains

`IndicatorValue(IndicatorName, ValueCode, Description, DisplayOrder)` has a composite
key. Generated discriminators and foreign keys fix each consuming column's domain;
BEFORE triggers also check membership. Renaming or deleting a referenced code is
rejected. Numeric integrity constraints remain in place. Editing a description
changes report labels without rewriting stored codes.

| Indicator | Consumers / current values |
| --- | --- |
| appointment_status | Scheduled, Checked In, In Progress, Completed, Cancelled, No Show |
| repair_status | Open, In Progress, Completed, Cancelled |
| estimate_status | Draft, Pending Approval, Approved, Rejected, Expired, Finalized |
| invoice_status | Draft, Finalized |
| repair_type | Seeded repair categories; administrative catalog additions do not add transition logic |
| user_role | Service Advisor, Technician, Manager |
| active_status | 0 Inactive, 1 Active |
| audit_action / audit_entity | Seeded operational/rejection actions and entity names |
| principal_type | Person, Service |
| procedure_name | Current protected/public procedure names used by entitlements and delegation |
| migration_status | Retained reserved catalog data: applying, applied, failed; no current runtime consumer |

The reserved catalog row above is preserved reference data, not a database build
mode or state registry. Adding a code never creates a permission, authentication
mechanism, procedure, or transition. VINs, usernames, part numbers, IDs, dates,
money, descriptions, and makes/models are open data or identifiers, not dropdowns.

## Dropdowns and reports

Authorized application roles can call:

```sql
CALL sp_ListIndicatorValues('repair_type');
CALL sp_ListIndicatorValues('appointment_status');
```

The reader returns codes, descriptions, and display ordering for the selected
domain. The label function is `fn_IndicatorDescription`; views for vehicle history,
technician workload, and repair reference labels expose decoded values. The
technician's appointment/repair views filter using its registered full login.

Native roles/grants are installed by `08_application_security.sql`, required for
application-ready deployments. Use `--with-application-security` during a fresh
build or `--provision-security` after a schema-only build. `--with-demo-accounts`
additionally creates optional fictional logins via `08_demo_accounts.sql`.
Identity/catalog seed rows alone do not create native accounts or roles.
All fresh builds and initial security provisioning refuse preexisting fixture principals; there is no
conditional grant path for existing roles. Explicit provisioning is covered by
[account setup](build-accounts.md).

## Session identity and acting on behalf of a person

`DatabasePrincipal` maps the exact `USER()` string, including host, to a Person or
Service. Fixture mappings do not create native accounts. Other people/hosts and
services need explicit administrative registration. An unregistered login,
including the setup account acting as a person, has no operational fallback.

For a person, NULL in an actor parameter derives the registered person; a supplied
different ID is rejected. `@app_user_id` remains only a checked compatibility hint,
not an identity source. New application writes use the public procedures rather
than direct table/view DML. See the [API catalog](procedure-operations.md).

For a service, the supplied person is a delegation request. `PrincipalDelegation`
must authorize the exact service/person/procedure, and `RoleProcedurePermission`
must authorize that person. `UserRolePolicy` checks the role/profile and active
technician. These tables have no application DML grants. Native EXECUTE is still
the outer entry gate; disabling the role providing it prevents entry.

`sp_ResolveActor`/`sp_ActorForWrite` authenticate the original login. Business
transactions install a protected `OperationContext` containing connection, login,
person, procedure, and correlation ID. Triggers consume that context, not caller
variables. It is removed before commit and rolls back with failed work. Definer
CURRENT_USER/CURRENT_ROLE must not be mistaken for the original session identity.

## Service setup example

For a complete fresh GUI database, [automated setup](installation.md#3-build-the-ods-and-provision-the-gui-service)
coordinates the existing safe build and service provisioner, resolves usernames
to verified live IDs, and installs the reviewed ten exact delegation pairs. It
does not assume seed IDs or grant Technician workflow delegations.

Use the separate [service provisioner](../scripts/provision_service.py) on an
existing, validated database. See [exact setup commands and recovery boundaries](build-accounts.md#separate-service-provisioning).
It never invokes the build/reset path and does not change `--provision-security`.
`--plan` is read-only; `--apply` is the explicit account/grant/registration step.
Passwords come from private prompts, a private file, or secret runtime variables,
never SQL checked into the repository.

The dedicated `shop_service_calls` role uses the existing native EXECUTE gate,
public procedure checks, service registration, and exact per-person delegations.
It does not inherit any person's role. The `operations` profile grants only the
columns needed for authenticated dashboard/list reads. No procedure EXECUTE is
granted unless an explicit delegation manifest names an existing user and an
approved public procedure permitted by that user's live database role/profile.
User IDs must be verified in the target database, not copied from sample data.

The application authenticates its OIDC end user before requesting a delegation;
MySQL independently checks the service/person/procedure and role. Provisioning
never gives the service business DML, security-policy writes, internal-routine
EXECUTE, or audit/history/context writes. Reruns add missing approved permissions,
leave credentials intact, and refuse conflicts or broader existing authority.

## Provenance and historical business records

Creators, approvers, finalizers, recorders, and completers must match verified
actors. Parent/key/provenance fields cannot be reassigned. New repairs start Open;
Draft estimates/invoices cannot prefill decision fields. Event timestamps come
from the actual database UTC clock, including protection from caller timestamp
and time-zone overrides. Parts usage captures sale/cost prices at completion.
Manager override is a separate `sp_OverrideRepairCompletion` operation with native
manager EXECUTE, manager procedure/transition permissions, and independent manager
checks. Services need exact delegation to the responsible manager for that operation.
Its nonblank reason is stored in protected OperationContext and correlated across
audit/event/history; session variables cannot provide it. Generic status completion
is denied for all roles. See [Manager Repair Override](procedure-operations.md#w4-manager-repair-override).

New audit/history rows record the session separately from the responsible person.
Unverified rejection attempts can retain a NULL person, with the claimed identity
in their request payload. Fixture records retain unknown historical session and
diagnostic fields as NULL. Initial mirrored snapshots record an observation time
without inventing prior actors, valid-from times, or change events.

Master/reference/security maintenance by the exact trusted local setup accounts
has system-only attribution, not a human fallback. Native account/grant changes,
trusted-owner DDL, and direct privilege errors are not a complete server audit.
See [history](temporal-audit.md) and [diagnostic boundaries](error-handling.md).

## Verification and remaining workflow work

```bash
python3 -B -m unittest discover -s tests -p test_reference_identity.py -v
python3 -B scripts/build.py --mysql "$MYSQL_BIN" --socket "$DEV_SOCKET" \
    --database "$VSM_DATABASE" -p --validate-only
```

Tests cover catalog membership, registered users/services, delegation, actor
assertions, native role gates, real timestamps, immutable provenance, rollback,
and preservation of custom catalog values. A generic metadata-driven transition
engine, end-user authentication/UI, action discovery, broader audit coverage, and
transaction-ownership redesign remain separate features. Reference data alone
does not implement them.

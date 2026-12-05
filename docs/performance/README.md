# Query performance

Current performance examples are read-only queries against a selected fresh
application database. They use the existing indexes and public read model, without
creating a second schema, dropping indexes, changing security, or loading synthetic
operational records as a setup account. Establish the database through the
[current installation](../../README.md#fresh-installation) first.

## Run current examples

```bash
MYSQL_BIN=/usr/local/mysql/bin/mysql
DEV_SOCKET=/absolute/path/to/private/mysql.sock
ODS_DATABASE=vsm_dev_operational

"$MYSQL_BIN" --no-defaults --socket="$DEV_SOCKET" --user=vsm_developer -p \
    --database="$ODS_DATABASE" --skip-force < docs/performance/perf_data.sql
"$MYSQL_BIN" --no-defaults --socket="$DEV_SOCKET" --user=vsm_developer -p \
    --database="$ODS_DATABASE" --skip-force < docs/performance/OPT-01_common_repairs_covering_index.sql
"$MYSQL_BIN" --no-defaults --socket="$DEV_SOCKET" --user=vsm_developer -p \
    --database="$ODS_DATABASE" --skip-force < docs/performance/OPT-02_daily_appointments_range_filter.sql
"$MYSQL_BIN" --no-defaults --socket="$DEV_SOCKET" --user=vsm_developer -p \
    --database="$ODS_DATABASE" --skip-force < docs/performance/OPT-03_auditlog_keyset_pagination.sql
```

The selected schema comes from `--database`; the files do not switch to a hardcoded
project database. `perf_data.sql` now reports current row counts and index inventory.
The three comparisons use EXPLAIN ANALYZE, which executes the SELECT and shows
actual rows/timings. It requires MySQL 8.0.18+. The developer is used only for
read access to all necessary tables; the [live demo](../../README.md#live-demonstration)
uses real application accounts for mutations.

| Comparison | Current method | Guide |
| --- | --- | --- |
| Common completed repairs | Ignore versus force the existing status/type covering index | [OPT-01](OPT-01_common_repairs_covering_index.md) |
| Daily appointments | DATE(column) versus a half-open date range | [OPT-02](OPT-02_daily_appointments_range_filter.md) |
| Generic audit paging | OFFSET versus an actual prior-page primary-key cursor | [OPT-03](OPT-03_auditlog_keyset_pagination.md) |

No script changes schema, grants, or data. The automated demonstration tests execute
all four files inside a read-only session, compare every application row afterward,
and revalidate all 282 definitions. The full test suite also checks the production
bounded temporal reader, its filters, and indexed pagination over generated events.

## Interpreting measurements

Record the server version, hardware, row counts/distribution, selected day/page,
cache warm-up, plan, rows read, sort/materialization, and timing. Keep parameters and
returned results equivalent between comparisons. Repeat on the same data; small
fixtures can favor scans or show noisy timings. Optimizer choices and throughput
are not guaranteed by an index's presence.

Successful procedure writes also pay for validation, locking, history, audit,
and indexes. Query-only experiments do not measure end-to-end application write
throughput. Native errors, concurrent transactions, and durability require separate
workload measurement. Never disable production guards or use broad application
DML grants to make a benchmark pass.

## Retained measurement evidence

The checked-in output files record an earlier MySQL Community Server 26.7.0
sample/synthetic workload on a MacBook Air. They are immutable observations from
that environment, not results from the current scripts or current-schema throughput
claims. The old bulk write/standalone table experiment is not a supported current
loader. Its captured output is retained for the original performance analysis;
new measurements should be captured separately outside the tracked source tree.

- [Workload output](perf_data_output.txt): recorded source data volumes and writes.
- [OPT-01 output](OPT-01_output.txt) and [synthetic scale output](OPT-01_scale_output.txt).
- [OPT-02 output](OPT-02_output.txt).
- [OPT-03 output](OPT-03_output.txt).

Inspect earlier source revisions through [Git](../../README.md#source-versions-with-git)
when studying how those measurements were produced. Checking out source does not
transform any existing database.

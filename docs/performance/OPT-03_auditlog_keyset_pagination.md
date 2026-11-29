# OPT-03: audit-log keyset pagination

OFFSET must visit and discard preceding rows. A primary-key predicate can seek to
the previous page's final key and read only the next page. IDs may have gaps, so
use the actual cursor rather than subtracting one from a selected ID.

[The current SQL comparison](OPT-03_auditlog_keyset_pagination.sql) compares the
second five-row page on the selected database, prints both first IDs, and uses
read-only EXPLAIN ANALYZE. The small page is intentional so it also works with the
fresh fixture. Use [the selected database commands](README.md#run-current-examples).

## Recorded measurement

[The saved output](OPT-03_output.txt) measured a deeper page in an earlier workload:

| Measure | OFFSET 50,000 | Keyset |
| --- | --- | --- |
| Rows read | 50,020 | 20 |
| First returned AuditLogID | 50001 | 50001 |
| Recorded time | 24.2 ms | 0.163 ms |

Those timings are evidence for that dataset, not the current fixture. Query results,
ordering, filters, and page boundaries must be equivalent before comparing speed.

The production temporal reader is a separate interface: `sp_ListAuditTrail` pages
by descending EventID, bounds page size to 1–200, and hydrates only the selected
history payloads. It preserves a caller-owned read transaction. See
[the temporal reader](../temporal-audit.md#denormalized-read-interface-and-pagination)
for filters, concurrency limits, and index tests. Generic AuditLog rejections do
not become successful temporal changes.

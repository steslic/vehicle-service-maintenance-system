# OPT-02: daily appointments with a range predicate

RQ-01 uses an inclusive day start and exclusive next-day bound. Applying DATE()
to every stored value can obscure the date index; the half-open range can use
`idx_ServiceAppointment_DateTime` directly and return date-ordered records.

[The current SQL example](OPT-02_daily_appointments_range_filter.sql) chooses the
earliest appointment day present in the selected database, compares both SELECT
plans, and prints both result counts. It does not change indexes or statistics.
Use [the selected database commands](README.md#run-current-examples). SQL date
ranges should use the intended database/session time convention consistently.

## Recorded measurement

[The saved output](OPT-02_output.txt) was taken on an earlier 20,010-row workload:

| Measure | DATE(column) | Half-open range |
| --- | --- | --- |
| Rows read | 20,010 | 25 |
| Access path | Full scan with filter/sort | Date-index range scan |
| Recorded scan/filter time | 7.23 ms | See saved range plan |
| Matching rows | 25 | 25 |

These are dated observations; run the current SQL to obtain plans for your actual
row counts and statistics. No synthetic load or application direct-write exception
is needed. See [measurement limits](README.md#retained-measurement-evidence).

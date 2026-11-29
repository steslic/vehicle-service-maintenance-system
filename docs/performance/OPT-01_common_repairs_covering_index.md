# OPT-01: completed repair aggregation and a covering index

RQ-03 groups completed repairs by type. The current index
`idx_Repair_Status_Type(Status, RepairType)` supports filtering and grouping from
index entries instead of fetching every Repair row. The query result is unchanged.

Run [the read-only SQL comparison](OPT-01_common_repairs_covering_index.sql) using
[the selected database commands](README.md#run-current-examples). IGNORE INDEX and
FORCE INDEX compare access paths without removing/recreating the deployed index.
EXPLAIN ANALYZE executes only SELECTs. Hints are for this experiment, not changes
to application query behavior. On small fixtures the optimizer's unhinted choice
and elapsed timings may differ.

## Recorded measurement

[The saved output](OPT-01_output.txt) used 20,008 repairs in an earlier workload:

| Measure | Scan | Covering lookup |
| --- | --- | --- |
| Rows read | 20,008 | 10,004 completed entries |
| Grouping | Temporary aggregate | Streaming group aggregate |
| Recorded time | 7.84 ms | 2.21 ms |

[The separate captured scale output](OPT-01_scale_output.txt) used a standalone
synthetic workload, not the full current validation/history/procedure path. Those
values are historical evidence, not current results or an invitation to create a
second copy of the application schema. See [measurement limits](README.md#retained-measurement-evidence).

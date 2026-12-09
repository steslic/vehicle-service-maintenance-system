# Vehicle Service Project ERD

The separate DuckDB warehouse is documented in the
[implemented dimensional ER diagram](warehouse-erd.md) and
[grain/metric contract](warehouse-model.md). This page and the existing
draw.io/SVG assets describe the original core ODS; the regional additions below
and authoritative SQL describe the fresh-build extensions.

## Purpose

This ER diagram represents the database design for the Vehicle Service and Maintenance Management System.

The [editable diagram](vehicle-service-erd.drawio) focuses on core business
relationships. The complete current 42-table schema, including reference/security
metadata, metadata-driven workflow policy, protected contexts, and mirrored histories, is authoritative in
[01_schema.sql](../sql/01_schema.sql). See [the technical design](tdd.md) and
[temporal model](temporal-audit.md) for those supporting structures.

## Assumptions

- Assumption: Each scheduled service appointment has one primary technician assigned.
- Assumption: A customer may own multiple vehicles.
- Assumption: A vehicle may have multiple service appointments over time.
- Assumption: Each repair estimate and invoice applies to one service appointment.
- Assumption: Vehicle maintenance history is based on completed repair records.
- Assumption: Status values for service appointments, repair estimates, repairs, and invoices are maintained through controlled allowed values.
- Assumption: Each service appointment may have at most one repair estimate and at most one invoice.
- Assumption: Customers do not have user accounts and do not directly access the system.
- Assumption: Repair estimates and invoices may contain both labor and parts line items.
- Assumption: An invoice is created for a service appointment after the related repair work has been completed.
- Assumption: Repair-estimate approval represents internal manager approval; customer approval is not modeled in this implementation.
- Assumption: A finalized estimate or invoice is considered complete and cannot be directly modified or deleted.

## Regional financial extensions

```mermaid
erDiagram
    Region ||--o{ ServiceAppointment : "service geography"
    ServiceAppointment ||--o{ Repair : "work performed"
    ServiceAppointment ||--o| Invoice : "finalized header revenue"
    Region {
        INT RegionID PK
        VARCHAR RegionCode UK
        VARCHAR RegionName
    }
    ServiceAppointment {
        INT AppointmentID PK
        INT RegionID FK
    }
    Repair {
        INT RepairID PK
        DECIMAL LaborHours
        DECIMAL ActualLaborCost "nullable approved total expense"
    }
```

Region definitions are immutable; Unknown has ID 0. Appointment region assignments
and repair expense are mirrored in existing temporal histories and audit. See
[regional reporting](regional-financial-reporting.md) for correction controls,
accounting assumptions and fresh-install commands. Original draw.io/SVG artifacts
remain reference diagrams for the earlier core model.

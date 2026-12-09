"""Expected temporal coverage for the current application schema.

Each entry names the source table, primary key, ordinary columns, and generated
columns. These are test expectations; this module does not generate SQL.
"""

TABLES = [
    ('Customer', 'CustomerID', 'CustomerID Name Phone Email', ''),
    ('Vehicle', 'VehicleID', 'VehicleID CustomerID VIN Make Model Year', ''),
    ('Technician', 'TechnicianID', 'TechnicianID Name Phone Email ActiveStatus', 'ActiveIndicator ActiveCode'),
    ('Part', 'PartID', 'PartID PartNumber PartName QuantityOnHand UnitCost UnitSellingPrice MinimumInventoryLevel ActiveStatus', 'ActiveIndicator ActiveCode'),
    ('UserAccount', 'UserID', 'UserID Username Name RoleType TechnicianID', 'RoleIndicator'),
    ('ServiceAppointment', 'AppointmentID', 'AppointmentID VehicleID TechnicianID CreatedByUserID AppointmentDateTime Status ServiceRequestDescription EstimatedDuration CreationTimestamp CancellationDate CancellationReason RegionID', 'StatusIndicator'),
    ('Repair', 'RepairID', 'RepairID AppointmentID CompletedByTechnicianID RepairDateTime RepairType RepairDescription LaborHours ActualLaborCost Status CompletionDateTime', 'StatusIndicator TypeIndicator'),
    ('RepairEstimate', 'EstimateID', 'EstimateID AppointmentID CreatedByUserID ApprovedByUserID EstimateDate Status TotalAmount ApprovalDateTime', 'StatusIndicator'),
    ('EstimateLineItem', 'EstimateID LineNumber', 'EstimateID LineNumber Description Quantity UnitPrice LineTotal', ''),
    ('Invoice', 'InvoiceID', 'InvoiceID AppointmentID CreatedByUserID FinalizedByUserID InvoiceDate Status TotalAmount FinalizationDateTime', 'StatusIndicator'),
    ('InvoiceLineItem', 'InvoiceLineItemID', 'InvoiceLineItemID InvoiceID Description Quantity UnitPrice LineTotal', ''),
    ('PartsUsage', 'PartsUsageID', 'PartsUsageID RepairID PartID RecordedByUserID QuantityUsed UnitSellingPriceAtTimeOfUse UnitCostAtTimeOfUse RecordedDateTime', ''),
    ('IndicatorValue', 'IndicatorName ValueCode', 'IndicatorName ValueCode Description DisplayOrder', ''),
    ('UserRolePolicy', 'RoleType', 'RoleType RequiresTechnician', 'RoleIndicator'),
    ('DatabasePrincipal', 'SessionAccount', 'SessionAccount PrincipalType UserID', 'TypeIndicator'),
    ('RoleProcedurePermission', 'RoleType ProcedureName', 'RoleType ProcedureName', 'RoleIndicator ProcedureIndicator'),
    ('PrincipalDelegation', 'SessionAccount UserID ProcedureName', 'SessionAccount UserID ProcedureName', 'ProcedureIndicator'),
]

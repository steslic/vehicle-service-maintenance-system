"""Deterministic fictional bootstrap records; never an installed-database seeder.

The builder inserts this SQL inside 06_sample_data.sql's snapshot boundary,
before triggers/security. Existing fixture IDs, employees and reference values
remain authoritative. All generated business IDs occupy 1000..1999.
"""

from datetime import date, datetime, time, timedelta
from decimal import Decimal


SNAPSHOT_BOUNDARY = '-- BEGIN INITIAL HISTORY SNAPSHOTS\n'


def sql_value(value):
    if value is None:
        return 'NULL'
    if isinstance(value, (int, Decimal)):
        return str(value)
    if isinstance(value, (datetime, date)):
        value = value.isoformat(sep=' ') if isinstance(value, datetime) else value.isoformat()
    return "'" + value.replace("'", "''") + "'"


def generate(anchor: date) -> str:
    """Return identical SQL for an identical UTC anchor date, without I/O/RNG.

    Repair expenses represent fictional Manager-approved opening balances,
    not customer charges, payroll evidence or a mutable technician wage rate.
    Inventory is a closing balance after the historical usage below.
    """
    statements = []

    def insert(table, columns, rows):
        if rows:
            statements.append('INSERT INTO `' + table + '` (' + ','.join('`' + c + '`' for c in columns.split())
                              + ') VALUES\n' + ',\n'.join('(' + ','.join(map(sql_value, row)) + ')' for row in rows) + ';')

    insert('Region', 'RegionID RegionCode RegionName', [(10, 'NORTHEAST', 'Northeast (fictional demo)'), (20, 'WEST', 'West (fictional demo)')])
    first = ('Avery', 'Morgan', 'Jordan', 'Taylor', 'Riley', 'Casey', 'Quinn')
    last = ('Maple', 'River', 'Brook', 'Meadow', 'Grove')
    insert('Customer', 'CustomerID Name Phone Email', [
        (1000+i, f'{first[i % 7]} {last[i // 7]} (Demo)', f'202-555-{100+i:04}', f'customer{i:02}@example.invalid') for i in range(35)])
    models = [('Honda', 'Civic'), ('Toyota', 'Corolla'), ('Ford', 'Escape'), ('Subaru', 'Forester'), ('Chevrolet', 'Equinox')]
    insert('Vehicle', 'VehicleID CustomerID VIN Make Model Year', [
        (1000+i, 1000+i, f'DEMO26V{i:010}', *models[i % 5], 2017+i % 9) for i in range(35)])
    insert('Technician', 'TechnicianID Name Phone Email ActiveStatus', [
        (1001+i, name+' (Demo)', f'202-555-{200+i:04}', f'tech{i}@example.invalid', 1)
        for i, name in enumerate(('Sam Cedar', 'Alex Birch', 'Drew Aspen', 'Robin Elm'))])
    part_names = ('Cabin Filter', 'Coolant', 'Drive Belt', 'Brake Fluid', 'Battery', 'Wheel Bearing',
                  'Tire Valve', 'Engine Oil', 'Drain Washer', 'Headlamp', 'Fuse', 'Sensor',
                  'Brake Hose', 'Thermostat', 'Gasket', 'Hose Clamp', 'Belt Tensioner', 'Bulb')
    costs = [Decimal('4.50') + Decimal(i)*Decimal('2.25') for i in range(18)]
    selling = [cost*2+Decimal('1.99') for cost in costs]
    insert('Part', 'PartID PartNumber PartName QuantityOnHand UnitCost UnitSellingPrice MinimumInventoryLevel ActiveStatus', [
        (1000+i, f'DEMO-{i:03}', name+' (Demo)', i % 4 if i < 8 else 25+i, costs[i], selling[i], 6, 1)
        for i, name in enumerate(part_names)])

    technicians = [1, 2, 1001, 1002, 1003, 1004]
    appointments, repairs, usages, invoices, lines = [], [], [], [], []
    by_appointment = {}
    # 112 completed, 50 scheduled, 28 checked in, 24 in progress, 10 cancelled.
    statuses = ['Completed']*112 + ['Scheduled']*50 + ['Checked In']*28 + ['In Progress']*24 + ['Cancelled']*10
    for i, status in enumerate(statuses):
        if i < 112:
            # Four completed appointments today; older work spans two quarters.
            day = anchor if i < 4 else anchor-timedelta(days=1+(i-4)*2)
            technician = technicians[(i*i+i//3) % 6]
            if i < 4:
                technician = technicians[i]
            hour = 8
        elif i < 214:
            slot = i-112+6  # today's afternoon slots leave completed work separate
            day, technician, hour = anchor+timedelta(days=slot//12), technicians[slot % 6], 8+6*((slot % 12)//6)
        else:
            day, technician, hour = anchor-timedelta(days=i-213), technicians[i % 6], 8
        start = datetime.combine(day, time(hour))
        appointment = (1000+i, 1000+i % 35, technician, 2, start, status,
                       f'Fictional demonstration service {i+1:03}', 360, start-timedelta(days=7),
                       day-timedelta(days=1) if status == 'Cancelled' else None,
                       'Fictional customer cancellation' if status == 'Cancelled' else None, 10 if i % 2 == 0 else 20)
        appointments.append(appointment)
        by_appointment[1000+i] = appointment

    # Every completed visit has completed work; eight have two tasks. Eight
    # active visits also have an in-progress repair. Fact grains stay distinct.
    repair_parents = list(range(112)) + list(range(8)) + list(range(190, 198))
    types = ('Oil Change', 'Brake Service', 'Diagnostic', 'Filter Replacement', 'Tune-Up')
    for i, parent in enumerate(repair_parents):
        appointment = by_appointment[1000+parent]
        start = appointment[4] + timedelta(hours=3 if 112 <= i < 120 else 0)
        hours = (Decimal('0.50'), Decimal('0.75'), Decimal('1.00'), Decimal('1.50'), Decimal('2.00'))[i % 5]
        completed = i < 120
        end = start+timedelta(minutes=int(hours*60)) if completed else None
        # Approved fictional amounts fixed per repair; never read live rates.
        expense = (hours*Decimal('32.00') + Decimal(i % 4)*Decimal('3.50')) if completed else None
        repairs.append((1000+i, appointment[0], appointment[2] if completed else None, start,
                        types[i % 5], 'Fictional demonstration task; approved opening labor expense',
                        hours, expense, 'Completed' if completed else 'In Progress', end))
        if completed and i < 90:
            for k in range(2):
                p = (i*2+k) % 18
                usages.append((1000+len(usages), 1000+i, 1000+p, 1, 1,
                               selling[p], costs[p], start+timedelta(minutes=5+k)))

    for i in range(80):
        appointment = by_appointment[1000+i]
        these_repairs = [r for r in repairs if r[1] == appointment[0]]
        labor = sum((r[6]*Decimal('95.00') for r in these_repairs), Decimal('0.00'))
        part_sales = [u[5] for u in usages if u[1] == 1000+i]
        amounts = [labor, *part_sales]
        finalized = i < 64
        finalized_at = max(r[9] for r in these_repairs)+timedelta(hours=1) if finalized else None
        invoices.append((1000+i, appointment[0], 2, 1 if finalized else None, appointment[4].date(),
                         'Finalized' if finalized else 'Draft', sum(amounts), finalized_at))
        for k, amount in enumerate(amounts):
            lines.append((1000+len(lines), 1000+i, 'Demo labor service' if k == 0 else f'Demo part charge {k}', 1, amount, amount))

    # Opening quotes use existing workflow states, not simulated transitions.
    # Each visit is distinct; declined/expired work has no repair or invoice.
    estimate_visits = [('Draft', parent) for parent in range(112, 118)]
    estimate_visits += [('Pending Approval', parent) for parent in range(162, 168)]
    estimate_visits += [('Approved', parent) for parent in range(190, 196)]
    estimate_visits += [('Rejected', parent) for parent in range(214, 218)]
    estimate_visits += [('Expired', parent) for parent in range(218, 220)]
    estimate_visits += [('Finalized', parent) for parent in range(10, 18)]
    # Quote-only descriptions: EstimateLineItem has no PartID or labor category.
    # A labor service is one item; its description explains fractional hours.
    quoted_parts = (
        (('Engine oil (quart)', 5, '6.99'), ('Oil filter', 1, '9.99'), ('Drain washer', 1, '1.49')),
        (('Front brake pad set', 1, '59.95'), ('Front brake rotor', 2, '79.95'), ('Brake fluid', 1, '12.50')),
        (('Replacement fuse', 2, '4.95'),),
        (('Cabin filter', 1, '24.95'), ('Engine air filter', 1, '22.50')),
        (('Spark plug', 4, '8.99'), ('Ignition boot', 4, '6.50')),
    )
    estimates, estimate_lines = [], []
    for i, (status, parent) in enumerate(estimate_visits):
        appointment = by_appointment[1000+parent]
        estimate_id = 1000+i
        visit_repairs = [r for r in repairs if r[1] == appointment[0]]
        task = types.index(visit_repairs[0][4]) if visit_repairs else i % len(types)
        hours = visit_repairs[0][6] if visit_repairs else (
            Decimal('0.50'), Decimal('0.75'), Decimal('1.00'), Decimal('1.50'), Decimal('2.00'))[task]
        quote = [(f'{types[task]} labor ({hours:.2f} hr at $95.00/hr; Demo)', 1,
                  hours*Decimal('95.00'))]
        if status == 'Finalized':
            # Preserve the existing billed visit exactly, including captured
            # part prices. These appointments each have one completed repair.
            quote += [(part_names[u[2]-1000]+' (Demo)', u[4], u[5])
                      for u in usages if u[1] == visit_repairs[0][0]]
        else:
            quote += [(description+' (Demo)', quantity, Decimal(price))
                      for description, quantity, price in quoted_parts[task]]
        total = sum((quantity*price for _, quantity, price in quote), Decimal('0.00'))
        estimate_day = min(anchor, appointment[4].date()-timedelta(days=6))
        decided = status in ('Approved', 'Rejected', 'Finalized')
        decision_time = datetime.combine(estimate_day, time(12)) if decided else None
        estimates.append((estimate_id, appointment[0], 2, 1 if decided else None,
                          estimate_day, status, total, decision_time))
        for number, (description, quantity, price) in enumerate(quote, 1):
            estimate_lines.append((estimate_id, number, description, quantity, price, quantity*price))

    insert('ServiceAppointment', 'AppointmentID VehicleID TechnicianID CreatedByUserID AppointmentDateTime Status ServiceRequestDescription EstimatedDuration CreationTimestamp CancellationDate CancellationReason RegionID', appointments)
    insert('Repair', 'RepairID AppointmentID CompletedByTechnicianID RepairDateTime RepairType RepairDescription LaborHours ActualLaborCost Status CompletionDateTime', repairs)
    insert('Invoice', 'InvoiceID AppointmentID CreatedByUserID FinalizedByUserID InvoiceDate Status TotalAmount FinalizationDateTime', invoices)
    insert('InvoiceLineItem', 'InvoiceLineItemID InvoiceID Description Quantity UnitPrice LineTotal', lines)
    insert('PartsUsage', 'PartsUsageID RepairID PartID RecordedByUserID QuantityUsed UnitSellingPriceAtTimeOfUse UnitCostAtTimeOfUse RecordedDateTime', usages)
    insert('RepairEstimate', 'EstimateID AppointmentID CreatedByUserID ApprovedByUserID EstimateDate Status TotalAmount ApprovalDateTime', estimates)
    insert('EstimateLineItem', 'EstimateID LineNumber Description Quantity UnitPrice LineTotal', estimate_lines)
    # Imported fictional observations, like the authoritative fixtures. No
    # fabricated temporal events: initial row histories remain Snapshot/unknown.
    insert('AuditLog', 'AuditLogID UserID Timestamp Action AffectedEntity AffectedRecordID PreviousValue NewValue', [
        (1000+i, 2, appointments[i][4]-timedelta(days=1), 'Status Change', 'ServiceAppointment', 1000+i,
         '{"Status":"Scheduled","Evidence":"Fictional imported observation"}',
         '{"Status":"Checked In","Evidence":"Fictional imported observation"}') for i in range(12)])
    return '\n'.join(statements)+'\n'

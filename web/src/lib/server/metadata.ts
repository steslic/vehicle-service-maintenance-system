import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { ApiError } from "./api-errors";
import type { MetadataReadAccess } from "./read-access";
import { readSnapshot } from "./read-snapshot";

type State = RowDataPacket & {
  entityType: string; status: string; indicatorName: string; description: string;
  displayOrder: number; isInitial: number; isTerminal: number; locksFinancialContent: number;
};
type Transition = RowDataPacket & {
  entityType: string; fromStatus: string; toStatus: string;
  procedureName: string; description: string; requiresReason: number;
};
type Indicator = RowDataPacket & {
  indicatorName: string; valueCode: string; description: string; displayOrder: number;
};

/** Advisory policy discovery, never proof that a mutation is currently allowed. */
export async function getWorkflowMetadata(access: MetadataReadAccess) {
  if (!Number.isSafeInteger(access.userId) || access.userId < 1 || access.userId > 2147483647) {
    throw new ApiError(403, "FORBIDDEN", "Access denied.");
  }
  return readSnapshot(async (connection) => {
    // No role comes from the caller. Check the mapped person/profile and the
    // original service session; do not invoke internal actor-context procedures.
    const [people] = await connection.execute<RowDataPacket[]>(
      {
        sql: `SELECT u.UserID FROM UserAccount u
              JOIN UserRolePolicy p ON p.RoleType = u.RoleType
              LEFT JOIN Technician technician ON technician.TechnicianID = u.TechnicianID
              JOIN DatabasePrincipal principal ON principal.SessionAccount = USER()
                   AND principal.PrincipalType = 'Service'
              WHERE u.UserID = ?
                AND ((p.RequiresTechnician = 0 AND u.TechnicianID IS NULL)
                  OR (p.RequiresTechnician = 1 AND technician.ActiveStatus = 1))`,
        timeout: 5000,
      },
      [access.userId],
    );
    if (people.length !== 1) throw new ApiError(403, "FORBIDDEN", "Access denied.");

    const [states] = await connection.execute<State[]>({
      sql: `SELECT s.EntityType AS entityType, s.Status AS status, s.StatusIndicator AS indicatorName,
                   i.Description AS description, i.DisplayOrder AS displayOrder,
                   s.IsInitial AS isInitial, s.IsTerminal AS isTerminal,
                   s.LocksFinancialContent AS locksFinancialContent
            FROM WorkflowState s JOIN IndicatorValue i
              ON i.IndicatorName = s.StatusIndicator AND i.ValueCode = s.Status
            ORDER BY s.EntityType ASC, i.DisplayOrder ASC, s.Status ASC`,
      timeout: 5000,
    });
    const [transitions] = await connection.execute<Transition[]>(
      {
        sql: `SELECT t.EntityType AS entityType, t.FromStatus AS fromStatus, t.ToStatus AS toStatus,
                     t.ProcedureName AS procedureName, i.Description AS description,
                     t.RequiresReason AS requiresReason
              FROM WorkflowTransition t
              JOIN WorkflowTransitionRole r ON r.EntityType = t.EntityType
                AND r.FromStatus = t.FromStatus AND r.ToStatus = t.ToStatus
                AND r.ProcedureName = t.ProcedureName
              JOIN UserAccount u ON u.RoleType = r.RoleType AND u.UserID = ?
              JOIN RoleProcedurePermission permission ON permission.RoleType = u.RoleType
                AND permission.ProcedureName = t.ProcedureName
              JOIN PrincipalDelegation delegation ON delegation.SessionAccount = USER()
                AND delegation.UserID = u.UserID AND delegation.ProcedureName = t.ProcedureName
              JOIN IndicatorValue i ON i.IndicatorName = t.ProcedureIndicator
                AND i.ValueCode = t.ProcedureName
              ORDER BY t.EntityType ASC, t.FromStatus ASC, t.ToStatus ASC, t.ProcedureName ASC`,
        timeout: 5000,
      },
      [access.userId],
    );
    const [indicatorValues] = await connection.execute<Indicator[]>({
      sql: `SELECT i.IndicatorName AS indicatorName, i.ValueCode AS valueCode,
                   i.Description AS description, i.DisplayOrder AS displayOrder
            FROM IndicatorValue i
            WHERE EXISTS (SELECT 1 FROM WorkflowState s WHERE s.StatusIndicator = i.IndicatorName)
            ORDER BY i.IndicatorName ASC, i.DisplayOrder ASC, i.ValueCode ASC`,
      timeout: 5000,
    });
    return {
      states: states.map(({ entityType, status, indicatorName, description, displayOrder, isInitial, isTerminal, locksFinancialContent }) => ({
        entityType, status, indicatorName, description, displayOrder,
        isInitial: isInitial === 1, isTerminal: isTerminal === 1,
        locksFinancialContent: locksFinancialContent === 1,
      })),
      transitions: transitions.map(({ entityType, fromStatus, toStatus, procedureName, description, requiresReason }) => ({
        entityType, fromStatus, toStatus, procedureName, description, requiresReason: requiresReason === 1,
      })),
      indicatorValues: indicatorValues.map(({ indicatorName, valueCode, description, displayOrder }) => ({
        indicatorName, valueCode, description, displayOrder,
      })),
    };
  });
}

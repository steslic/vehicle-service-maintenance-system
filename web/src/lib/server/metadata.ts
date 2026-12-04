import "server-only";
import { readGuiCatalog } from "./gui-metadata";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { MetadataReadAccess } from "./read-access";
import { authorizedReadSnapshot } from "./read-authorization";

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
async function readMetadata(connection: PoolConnection, userId: number) {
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
    [userId],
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
}

export type WorkflowMetadata = Awaited<ReturnType<typeof readMetadata>>;

export function getWorkflowMetadata(access: MetadataReadAccess) {
  return authorizedReadSnapshot("metadata", access, connection => readMetadata(connection, access.userId));
}

/** Private capability discovery; native grants are never returned to browsers. */
export function getActionMetadata(access: MetadataReadAccess) {
  return authorizedReadSnapshot("metadata", access, async connection => {
    const metadata = await readMetadata(connection, access.userId);
    const executable = await nativeExecutableProcedures(connection);
    return { metadata, executable, catalog: await readGuiCatalog(connection) };
  });
}

/** Fixed native capability discovery shared by transition and creation forms. */
export async function nativeExecutableProcedures(connection: PoolConnection) {
  const [roles] = await connection.query<(RowDataPacket & { roles: string })[]>("SELECT CAST(CURRENT_ROLE() AS CHAR) AS roles");
  const executable = new Set<string>();
  // The documented service role must actually be active, not merely granted.
  if (roles[0]?.roles === "`shop_service_calls`@`%`") {
    const [rows] = await connection.query<RowDataPacket[]>("SHOW GRANTS FOR CURRENT_USER USING 'shop_service_calls'@'%'");
    for (const row of rows) for (const grant of Object.values(row)) {
      if (typeof grant !== "string" || grant.includes("WITH GRANT OPTION")) continue;
      const match = /^GRANT EXECUTE ON PROCEDURE `([^`]+)`\.`([a-zA-Z][a-zA-Z0-9_]*)` TO /.exec(grant);
      if (match && match[1].toLowerCase() === process.env.MYSQL_DATABASE?.toLowerCase()) executable.add(match[2].toLowerCase());
    }
  }
  return executable;
}

import "server-only";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { ApiError } from "./api-errors";
import { readSnapshot, temporaryTableReadSnapshot } from "./read-snapshot";
import { scopeForRole, type ReadAccess, type ReadResource, type ReadScope } from "./read-policy";

type Profile = RowDataPacket & { userId: number; roleType: string; technicianId: number | null };
export type AuthorizedReadScope = Readonly<{ userId: number; roleType: string; scope: ReadScope; technicianId: number | null }>;

/** Resolve current authority in the SAME snapshot as the data being read. */
export async function authorizedReadSnapshot<T, R extends ReadResource>(
  resource: R,
  access: ReadAccess<R>,
  read: (connection: PoolConnection, scope: AuthorizedReadScope) => Promise<T>,
): Promise<T> {
  return authorizedSnapshot(resource, access, read, readSnapshot);
}

/** Same identity/policy checks, for the fixed temporary-table audit reader only. */
export async function authorizedTemporalReadSnapshot<T>(
  access: ReadAccess<"audit">,
  read: (connection: PoolConnection, scope: AuthorizedReadScope) => Promise<T>,
): Promise<T> {
  return authorizedSnapshot("audit", access, read, temporaryTableReadSnapshot);
}

async function authorizedSnapshot<T, R extends ReadResource>(
  resource: R, access: ReadAccess<R>,
  read: (connection: PoolConnection, scope: AuthorizedReadScope) => Promise<T>,
  snapshot: typeof readSnapshot,
): Promise<T> {
  if (!access || access.resource !== resource || !Number.isSafeInteger(access.userId)
      || access.userId < 1 || access.userId > 2147483647) throw new ApiError(403, "FORBIDDEN", "Access denied.");
  return snapshot(async (connection) => {
    // USER() is the real native login. No caller variable, token role, mutation
    // entitlement or procedure delegation is used to grant a SELECT scope.
    const [rows] = await connection.query<Profile[]>(
      {
        sql: `SELECT u.UserID AS userId, policy.RoleType AS roleType, u.TechnicianID AS technicianId
              FROM UserAccount u
              JOIN UserRolePolicy policy ON policy.RoleType = u.RoleType
              LEFT JOIN Technician technician ON technician.TechnicianID = u.TechnicianID
              JOIN DatabasePrincipal principal ON principal.SessionAccount = USER()
                AND principal.PrincipalType = 'Service' AND principal.UserID IS NULL
              WHERE u.UserID = ?
                AND ((policy.RequiresTechnician = 0 AND u.TechnicianID IS NULL)
                  OR (policy.RequiresTechnician = 1 AND technician.ActiveStatus = 1))`,
        timeout: 5000,
      },
      [access.userId],
    );
    if (rows.length !== 1 || rows[0].userId !== access.userId) throw new ApiError(403, "FORBIDDEN", "Access denied.");
    const profile = rows[0];
    const scope = scopeForRole(profile.roleType, resource);
    if (scope === "assigned" && (!Number.isSafeInteger(profile.technicianId) || profile.technicianId! < 1)) {
      throw new ApiError(403, "FORBIDDEN", "Access denied.");
    }
    return read(connection, { userId: access.userId, roleType: profile.roleType, scope, technicianId: profile.technicianId });
  });
}

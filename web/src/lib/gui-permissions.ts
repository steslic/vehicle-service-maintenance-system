/** Advisory UI capabilities, recalculated by the server from current authority.
 * API readers and stored procedures enforce authorization independently. */
export type ResourcePermissions = { view: boolean; create: boolean; edit: boolean; remove: boolean };
export type GuiPermissions = {
  resources: string[];
  maintenance: Record<string, ResourcePermissions>;
};

import { recordResources } from "./record-contract";

/** Shared UI routes; permissions still come from the authenticated backend. */
export const workspaceResources = recordResources;
export function isWorkspaceResource(resource: string): resource is typeof workspaceResources[number] {
  return (workspaceResources as readonly string[]).includes(resource);
}
export function primaryResourcePath(resource: string): string {
  return isWorkspaceResource(resource) || resource === "estimates" ? `/${resource}` : `/manage/${resource}`;
}
export function recordFieldsHref(resource: string, key?: string): string {
  const query = new URLSearchParams();
  if (isWorkspaceResource(resource)) query.set("view", "records");
  if (key !== undefined) query.set("key", key);
  return `${primaryResourcePath(resource)}${query.size ? `?${query}` : ""}`;
}
export function legacyWorkspaceHref(resource: string, params: Record<string, string | string[] | undefined>): string | null {
  if (!isWorkspaceResource(resource) && resource !== "estimates") return null;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && key !== "view") for (const entry of Array.isArray(value) ? value : [value]) query.append(key, entry);
  }
  // Retain query state and editor keys from bookmarked management pages.
  if (isWorkspaceResource(resource)) query.set("view", "records");
  return `${primaryResourcePath(resource)}${query.size ? `?${query}` : ""}`;
}

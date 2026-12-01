import "server-only";
import { ApiError } from "./api-errors";

/**
 * Deliberately closed until a real server-side identity integration AND an
 * authorized read scope are available. A shared service login is not a person.
 * Replace this gate only with verified authentication and database-backed access
 * decisions; do not add browser claims, default actors, or an environment bypass.
 */
export async function requireBusinessReadAccess(): Promise<void> {
  throw new ApiError(503, "AUTHENTICATION_UNAVAILABLE", "Service temporarily unavailable.");
}

export type MetadataReadAccess = Readonly<{ userId: number }>;

/** Must eventually supply a person mapped from a verified server-side subject. */
export async function requireMetadataReadAccess(): Promise<MetadataReadAccess> {
  throw new ApiError(503, "AUTHENTICATION_UNAVAILABLE", "Service temporarily unavailable.");
}

/** Separate from general reads: existing native audit access is manager-only. */
export async function requireAuditReadAccess(): Promise<void> {
  throw new ApiError(503, "AUTHENTICATION_UNAVAILABLE", "Service temporarily unavailable.");
}

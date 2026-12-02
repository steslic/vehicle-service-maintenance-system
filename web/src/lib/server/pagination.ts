import "server-only";
import { ApiError } from "./api-errors";

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export type Pagination = { page: number; pageSize: number; offset: number };

function positiveInteger(params: URLSearchParams, name: string, fallback: number): number {
  const values = params.getAll(name);
  if (values.length === 0) return fallback;
  const value = values[0];
  const parsed = Number(value);
  if (values.length !== 1 || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(parsed)) {
    throw new ApiError(400, "INVALID_PAGINATION", `${name} must be a single positive integer.`);
  }
  return parsed;
}

export function parsePagination(params: URLSearchParams): Pagination {
  const page = positiveInteger(params, "page", 1);
  const pageSize = positiveInteger(params, "pageSize", DEFAULT_PAGE_SIZE);
  if (pageSize > MAX_PAGE_SIZE) {
    throw new ApiError(400, "INVALID_PAGINATION", `pageSize must not exceed ${MAX_PAGE_SIZE}.`);
  }
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) {
    throw new ApiError(400, "INVALID_PAGINATION", "The requested page is too large.");
  }
  return { page, pageSize, offset };
}

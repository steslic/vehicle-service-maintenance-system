"use client";
import Link from "next/link";
import { isWorkspaceResource, recordFieldsHref } from "@/lib/resource-navigation";
import { useAccessSession } from "./access-provider";

/** Switching resets filters because the APIs have different filter contracts. */
export function ResourceViews({resource, records = false}: {resource: string; records?: boolean}) {
  const {authenticated, permissions} = useAccessSession();
  if (!authenticated || !isWorkspaceResource(resource)) return null;
  return <nav aria-label="Resource views" className="mb-5 flex gap-4 text-sm font-semibold text-teal-800">
    {permissions?.resources?.includes(resource) && <Link className="underline" href={`/${resource}`} aria-current={!records ? "page" : undefined}>Work view</Link>}
    {permissions?.maintenance?.[resource]?.view && <Link className="underline" href={recordFieldsHref(resource)} aria-current={records ? "page" : undefined}>Record fields</Link>}
  </nav>;
}

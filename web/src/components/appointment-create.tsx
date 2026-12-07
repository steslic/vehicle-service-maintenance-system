"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { AppointmentCreation } from "@/lib/appointment-creation";
import { createAppointment } from "@/lib/client-api";
import { useAccessSession } from "./access-provider";
import { MetadataForm } from "./metadata-form";
import { OperationsWorkspace } from "./operations-nav";
import { ReadState, useProtectedRead } from "./read-state";

export function AppointmentCreateLink() {
  const session = useAccessSession();
  const result = useProtectedRead<AppointmentCreation>("/api/appointments/create", session.authenticated, session.generation, 0, session.expire);
  if (result?.data?.resource !== "appointments" || result.error || result.data.availability !== "ready" || !result.data.action) return null;
  return <Link className="button-primary" href="/appointments/new">{result.data.title}</Link>;
}

export function AppointmentCreate() {
  const session = useAccessSession(); const router = useRouter(); const [revision, refresh] = useState(0);
  const [created, setCreated] = useState<{ recordId: number; warnings: boolean; generation: number }>();
  const result = useProtectedRead<AppointmentCreation>("/api/appointments/create", session.authenticated, session.generation, revision, session.expire);
  const reload = () => refresh(value => value + 1);
  return <OperationsWorkspace view="appointments"><main className="mx-auto max-w-4xl px-5 py-8 sm:px-8 sm:py-10">
    <Link className="text-sm font-semibold text-teal-800 hover:underline" href="/appointments">← Back to appointments</Link>
    <h1 className="mt-6 text-3xl font-bold">{result?.data?.title ?? "New appointment"}</h1>
    <p className="mb-6 mt-3 text-slate-600">{result?.data?.help ?? "Select existing records and enter appointment details. Times use UTC; your signed-in identity is recorded as creator."}</p>
    {!session.authenticated || !result || result.error ? <ReadState connected={session.authenticated} error={result?.error} retry={reload} />
      : created?.generation === session.generation ? <section className="panel" role="status"><h2 className="text-xl font-semibold">Appointment #{created.recordId} created</h2>
        <p className="mt-3">{created.warnings ? "The database returned a notice. Review the new appointment before continuing." : "Opening the new appointment."}</p><Link className="button-primary mt-4" href={`/appointments/${created.recordId}`}>Open appointment</Link></section>
      : !result.data?.action || result.data.availability !== "ready" ? <section className="panel" role="status"><h2 className="text-xl font-semibold">Appointment creation is unavailable</h2>
        <p className="mt-3 text-slate-600">Your account or the application service is not configured to create appointments. Ask the administrator to review access.</p><button className="button-secondary mt-4" onClick={reload}>Refresh creation form</button></section>
      : <section className="panel"><MetadataForm key={`${session.generation}:${revision}:${result.data.action.id}`} action={result.data.action}
        onExecute={(values, signal) => createAppointment(result.data!.action!.id, values, signal)}
        onSuccess={result => { setCreated({ ...result, generation: session.generation }); router.replace(`/appointments/${result.recordId}`); router.refresh(); }} onExpire={session.expire} onRefresh={reload}
        targetCaption="Initial status" refreshLabel="Refresh creation form" pendingText="Creating the appointment. Keep this page open; do not submit it again."
        unconfirmedMessage="The booking outcome could not be confirmed. Check the Appointments list before trying again; the appointment may already have been created."
        confirmationText="Create this appointment for the selected customer, vehicle and technician using the UTC time, description and duration shown? Review the details before confirming." /></section>}
  </main></OperationsWorkspace>;
}

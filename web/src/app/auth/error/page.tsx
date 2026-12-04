import Link from "next/link";

export default async function AuthenticationError({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const { reason } = await searchParams;
  const message = reason === "access_denied" ? "Your provider account is not mapped to an authorized application user. Ask the administrator to review your access."
    : reason === "unavailable" ? "Sign-in setup is incomplete or the identity or session service is unavailable. Ask the administrator to check the HTTPS, identity provider, and session-store configuration."
    : "Sign in could not be completed. The request may have expired or been rejected. Please try again.";
  return <main className="mx-auto max-w-3xl px-6 py-12"><section className="panel" role="alert">
    <h1 className="text-2xl font-bold">Unable to sign in</h1><p className="mt-4 text-slate-600">{message}</p>
    <Link href="/dashboard" className="button-secondary mt-6">Return to dashboard</Link>
  </section></main>;
}

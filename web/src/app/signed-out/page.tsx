import Link from "next/link";

export default async function SignedOut({ searchParams }: { searchParams: Promise<{ provider?: string }> }) {
  const { provider } = await searchParams;
  return <main className="mx-auto max-w-3xl px-6 py-12"><section className="panel">
    <h1 className="text-2xl font-bold">You’re signed out of this application</h1>
    <p className="mt-4 text-slate-600">You can sign in again when you’re ready to return to operations.</p>
    {provider === "unavailable" && <p className="mt-4 text-slate-600" role="status">Provider logout was unavailable. Your provider session may still be active; use your provider’s sign-out page to end it.</p>}
    <Link href="/dashboard" className="button-secondary mt-6">Return to dashboard</Link>
  </section></main>;
}

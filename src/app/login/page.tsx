import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft, FlaskConical, KeyRound, ShieldCheck } from "lucide-react";
import { Logo } from "@/components/ui";
import { googleConfigured } from "@/server/google";

export const metadata: Metadata = { title: "Sign in · SENTINEL" };

const ERRORS: Record<string, string> = {
  session_expired: "Your session ended. Sign in again to continue.",
  google_not_configured:
    "Google sign-in is not set up on this server yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see the README), or explore the demo workspace.",
  google_cancelled: "Google sign-in was cancelled.",
  google_state: "That sign-in link expired or was opened in another browser. Please try again.",
  google_failed: "Google could not confirm your account. Please try again.",
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

async function SignInOptions({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const google = googleConfigured();
  const message = error ? (ERRORS[error] ?? "Sign-in failed. Please try again.") : null;

  return (
    <div className="space-y-4">
      {message && (
        <p role="alert" className="rounded-xl border border-hold/25 bg-hold/5 px-4 py-3 text-sm text-hold">
          {message}
        </p>
      )}

      {google ? (
        <a href="/api/auth/google/start" className="btn btn-ghost w-full justify-center py-3">
          <GoogleMark /> Continue with Google
        </a>
      ) : (
        <div className="rounded-xl border hairline p-4">
          <button disabled className="btn btn-ghost w-full justify-center py-3">
            <GoogleMark /> Continue with Google
          </button>
          <p className="mt-2 text-xs text-subtle">
            Not configured on this server: set <span className="font-mono">GOOGLE_CLIENT_ID</span> and{" "}
            <span className="font-mono">GOOGLE_CLIENT_SECRET</span>.
          </p>
        </div>
      )}

      <div className="flex items-center gap-3 text-xs text-subtle">
        <span className="h-px flex-1 bg-fg/10" /> or <span className="h-px flex-1 bg-fg/10" />
      </div>

      <form action="/api/auth/demo" method="post">
        <button className="btn btn-primary w-full justify-center py-3">
          <FlaskConical className="h-4 w-4 text-sky" aria-hidden /> Explore the demo workspace
        </button>
      </form>
      <p className="text-center text-xs text-subtle">
        The demo opens a private workspace with three agents, two weeks of history and requests waiting for approval. It is
        deleted after 24 hours.
      </p>
    </div>
  );
}

export default function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-12">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[520px] w-[820px] -translate-x-1/2 rounded-full bg-sky/12 blur-3xl" aria-hidden />
      <div className="relative grid w-full max-w-4xl overflow-hidden rounded-3xl border hairline bg-white shadow-[0_30px_70px_-40px_rgb(16_41_61/0.35)] md:grid-cols-[1fr_1.05fr]">
        <div className="relative hidden flex-col justify-between border-r hairline bg-ice p-8 md:flex">
          <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
            <ArrowLeft className="h-4 w-4" aria-hidden /> Back to site
          </Link>
          <div className="relative mx-auto my-6 aspect-square w-full max-w-[280px]">
            <div className="absolute inset-6 rounded-full bg-sky/25 blur-3xl" aria-hidden />
            <Image src="/brand/yeti.webp" alt="The SENTINEL yeti companion on its ice throne" fill sizes="280px" className="relative rounded-3xl object-cover shadow-[0_30px_60px_-30px_rgb(31_111_168/0.5)]" priority />
          </div>
          <ul className="space-y-2.5 text-sm text-muted">
            <li className="flex gap-2">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-allow" aria-hidden /> Every agent action checked before it runs
            </li>
            <li className="flex gap-2">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-cyan" aria-hidden /> Approvals protected by your own passcode
            </li>
          </ul>
        </div>

        <div className="p-8 sm:p-10">
          <Logo />
          <h1 className="display mt-8 text-5xl text-navy">Sign in</h1>
          <p className="mb-8 mt-3 text-muted">Control what your AI agents are allowed to do.</p>
          <Suspense fallback={<div className="skeleton h-40 rounded-xl" />}>
            <SignInOptions searchParams={searchParams} />
          </Suspense>
          <Link href="/" className="mt-8 inline-flex items-center gap-1.5 text-xs text-subtle hover:text-fg md:hidden">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to site
          </Link>
        </div>
      </div>
    </main>
  );
}

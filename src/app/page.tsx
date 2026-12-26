import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Navbar } from "@/components/landing/Navbar";
import { Character } from "@/components/landing/Character";
import { RevealController } from "@/components/landing/Reveal";
import { LogoMark } from "@/components/ui";

const STEPS = [
  {
    title: "Set the limits",
    body: "Give each agent a budget, a single-action limit, approved suppliers and an approval threshold. Bring your own agent with an API key, or run one inside SENTINEL.",
  },
  {
    title: "Every action is checked first",
    body: "Before anything runs, eight checks decide: allowed, held for you, or denied. The reason is recorded either way.",
  },
  {
    title: "You approve the big ones",
    body: "Requests over the threshold wait for your passcode. If the money sits in a Sui vault, your wallet signs as well.",
  },
];

const RULES: { when: string; then: string; tone: "allow" | "hold" | "deny" }[] = [
  { when: "Below the approval threshold", then: "Paid by SENTINEL", tone: "allow" },
  { when: "At or above the threshold", then: "Needs your wallet", tone: "hold" },
  { when: "Supplier not on the list", then: "Never", tone: "deny" },
  { when: "More than the budget left", then: "Never", tone: "deny" },
  { when: "Authority expired or suspended", then: "Never", tone: "deny" },
  { when: "Same request paid twice", then: "Never", tone: "deny" },
];

const TONE = { allow: "text-[#7fe0b4]", hold: "text-[#f3c76b]", deny: "text-[#ff9aa6]" };

function DemoButton({ children, variant = "primary" }: { children: React.ReactNode; variant?: "primary" | "ghost" }) {
  return (
    <form action="/api/auth/demo" method="post">
      <button className={`btn btn-${variant} px-5 py-3 text-[15px]`}>{children}</button>
    </form>
  );
}

export default function Home() {
  return (
    <>
      <Navbar />
      <RevealController />
      <main className="overflow-x-clip">
        {/* Hero */}
        <section className="relative px-5 pb-20 pt-32 sm:pt-40 lg:pb-28">
          <div
            className="pointer-events-none absolute right-0 top-0 -z-10 h-[620px] w-[720px] bg-[radial-gradient(ellipse_at_70%_30%,rgb(168_216_240/0.55),transparent_65%)]"
            aria-hidden
          />
          <div className="mx-auto grid max-w-6xl items-center gap-16 lg:grid-cols-[1.2fr_0.8fr]">
            <div className="animate-fade-up">
              <h1 className="display text-[3.4rem] text-navy sm:text-7xl lg:text-[5.4rem]">
                Let agents spend.
                <br />
                <em className="text-accent">Only what you allow.</em>
              </h1>
              <p className="mt-8 max-w-xl text-lg leading-relaxed text-muted">
                SENTINEL checks every action an AI agent tries before it runs. It allows the action, holds it for you, or
                denies it, and keeps the receipt. Budgets can sit in a Sui vault, so the limits hold even outside our servers.
              </p>
              <div className="mt-10 flex flex-wrap items-center gap-3">
                <DemoButton>
                  Try the live demo <ArrowRight className="h-4 w-4" aria-hidden />
                </DemoButton>
                <Link href="/login" className="btn btn-ghost px-5 py-3 text-[15px]">
                  Sign in with Google
                </Link>
              </div>
              <p className="mt-4 text-sm text-subtle">No sign-up for the demo. The approval passcode is shown inside.</p>
            </div>
            <Character />
          </div>
        </section>

        {/* How it works */}
        <section id="how" className="scroll-mt-20 border-t hairline bg-white px-5 py-24 sm:py-32">
          <div className="mx-auto max-w-6xl">
            <h2 className="display text-5xl text-navy sm:text-6xl" data-reveal>
              How it works
            </h2>
            <ol className="mt-16 grid gap-12 md:grid-cols-3 md:gap-10">
              {STEPS.map((s, i) => (
                <li key={s.title} data-reveal style={{ ["--reveal-delay" as string]: `${i * 90}ms` }}>
                  <span className="display block text-6xl text-sky">{i + 1}</span>
                  <h3 className="mt-6 text-lg font-semibold text-navy">{s.title}</h3>
                  <p className="mt-3 leading-relaxed text-muted">{s.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Sui guarantees */}
        <section id="sui" className="scroll-mt-20 bg-navy px-5 py-24 text-white sm:py-32">
          <div className="mx-auto grid max-w-6xl gap-14 lg:grid-cols-2 lg:items-center">
            <div data-reveal>
              <p className="text-sm font-medium tracking-wide text-sky">Enforced on Sui</p>
              <h2 className="display mt-4 text-5xl sm:text-6xl">
                Even SENTINEL
                <br />
                <em className="text-[#a8d8f0]">can&apos;t overspend.</em>
              </h2>
              <p className="mt-6 max-w-md leading-relaxed text-[#b9cad8]">
                Your wallet funds a vault for each agent. SENTINEL&apos;s key can only make small payments to approved
                suppliers. Anything bigger moves only when your own wallet signs it.
              </p>
            </div>
            <div data-reveal style={{ ["--reveal-delay" as string]: "90ms" }}>
              <div className="flex justify-between border-b border-white/15 pb-3 text-xs uppercase tracking-wider text-[#8aa3b8]">
                <span>When a payment is</span>
                <span>The vault says</span>
              </div>
              <ul>
                {RULES.map((r) => (
                  <li key={r.when} className="flex items-center justify-between gap-4 border-b border-white/10 py-4">
                    <span className="text-[#dbe7f0]">{r.when}</span>
                    <span className={`font-mono text-sm ${TONE[r.tone]}`}>{r.then}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* CTA */}
        <section className="bg-ice px-5 py-24 sm:py-28">
          <div className="mx-auto max-w-6xl" data-reveal>
            <h2 className="display max-w-3xl text-5xl text-navy sm:text-6xl">Give your agents a budget, not a blank cheque.</h2>
            <div className="mt-10 flex flex-wrap gap-3">
              <DemoButton>
                Open the demo <ArrowRight className="h-4 w-4" aria-hidden />
              </DemoButton>
              <Link href="/login" className="btn btn-ghost px-5 py-3 text-[15px]">
                Sign in
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="px-5 py-8">
        <div className="mx-auto flex max-w-6xl flex-col justify-between gap-4 text-sm text-subtle sm:flex-row sm:items-center">
          <span className="flex items-center gap-2">
            <LogoMark className="h-5 w-5" /> SENTINEL: controlled authority for AI agents
          </span>
          <nav className="flex gap-6" aria-label="Footer">
            <a href="#how" className="hover:text-fg">
              How it works
            </a>
            <a href="#sui" className="hover:text-fg">
              Sui
            </a>
            <Link href="/login" className="hover:text-fg">
              Sign in
            </Link>
          </nav>
        </div>
      </footer>
    </>
  );
}

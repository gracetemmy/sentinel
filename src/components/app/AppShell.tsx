"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  Activity,
  ArrowLeft,
  Bot,
  Gauge,
  Inbox,
  KeyRound,
  LogOut,
  Menu,
  ScrollText,
  Settings,
  TerminalSquare,
  X,
} from "lucide-react";
import { LoadingBlock, Logo, Toaster, cx } from "@/components/ui";
import { useSentinelSnapshot } from "@/lib/store";

const WalletProvider = dynamic(() => import("./wallet/WalletProvider"), {
  ssr: false,
  loading: () => (
    <div className="p-10">
      <LoadingBlock rows={4} />
    </div>
  ),
});
const WalletButton = dynamic(() => import("./wallet/WalletButton"), { ssr: false });

const NAV = [
  { href: "/app", label: "Overview", Icon: Gauge },
  { href: "/app/agents", label: "Agents", Icon: Bot },
  { href: "/app/console", label: "Console", Icon: TerminalSquare },
  { href: "/app/approvals", label: "Approvals", Icon: Inbox, badge: true },
  { href: "/app/activity", label: "Activity", Icon: Activity },
  { href: "/app/audit", label: "Audit log", Icon: ScrollText },
  { href: "/app/settings", label: "Settings", Icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const snap = useSentinelSnapshot();
  const pending = snap?.state.actions.filter((a) => a.status === "pending_approval" || (a.status === "executing" && a.approval)).length ?? 0;
  const [menuOpen, setMenuOpen] = useState(false);

  const nav = (
    <nav aria-label="Dashboard" className="flex flex-col gap-0.5">
      {NAV.map(({ href, label, Icon, badge }) => {
        const active = href === "/app" ? pathname === "/app" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            onClick={() => setMenuOpen(false)}
            className={cx(
              "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
              active ? "bg-ice text-fg font-medium" : "text-muted hover:bg-fg/[0.04] hover:text-fg",
            )}
          >
            <Icon className={cx("h-4 w-4", active ? "text-accent" : "text-subtle group-hover:text-muted")} aria-hidden />
            <span className="flex-1">{label}</span>
            {badge && pending > 0 && (
              <span className="rounded-full bg-hold/15 px-1.5 py-px font-mono text-[11px] text-hold" aria-label={`${pending} pending`}>
                {pending}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );

  const me = snap?.me;
  const footer = (
    <div className="space-y-3 border-t hairline pt-4">
      <div className="px-1">
        <div className="mb-1.5 px-2 text-[11px] font-medium uppercase tracking-wider text-subtle">Sui wallet</div>
        <WalletButton compact />
      </div>
      {me && (
        <div className="flex items-center gap-3 rounded-lg px-3 py-2">
          {me.picture ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={me.picture} alt="" width={28} height={28} className="h-7 w-7 rounded-full" referrerPolicy="no-referrer" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src="/brand/yeti-face.webp" alt="" width={28} height={28} className="h-7 w-7 rounded-full" />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm">{me.name}</div>
            <div className="truncate text-[11px] text-subtle">{me.provider === "demo" ? "Demo workspace" : me.email}</div>
          </div>
          <form action="/api/auth/logout" method="post">
            <button className="rounded-md p-1.5 text-muted hover:bg-fg/5 hover:text-fg" aria-label="Sign out" title="Sign out">
              <LogOut className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
      <Link
        href="/"
        className="flex items-center gap-3 rounded-lg px-3 py-1.5 text-xs text-subtle transition-colors hover:text-fg"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to site
      </Link>
    </div>
  );

  return (
    <WalletProvider>
      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col gap-6 overflow-y-auto border-r hairline bg-white px-3 py-5 lg:flex">
          <div className="px-3">
            <Logo href="/app" />
          </div>
          <div className="flex-1">{nav}</div>
          {footer}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b hairline bg-white/85 px-4 backdrop-blur-xl lg:hidden">
            <Logo href="/app" />
            <button
              className="rounded-lg p-2 text-muted hover:text-fg"
              onClick={() => setMenuOpen((o) => !o)}
              aria-expanded={menuOpen}
              aria-controls="app-mobile-nav"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </header>
          {menuOpen && (
            <div id="app-mobile-nav" className="sticky top-14 z-20 flex flex-col gap-3 border-b hairline bg-white/95 p-3 backdrop-blur-xl lg:hidden">
              {nav}
              {footer}
            </div>
          )}

          {me?.provider === "demo" && (
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-sky/25 bg-ice px-4 py-2 text-center text-xs text-muted">
              <span>
                <strong className="text-fg">Demo workspace</strong> — private to you, with two weeks of sample activity.
              </span>
              <span className="inline-flex items-center gap-1.5">
                <KeyRound className="h-3.5 w-3.5 text-cyan" aria-hidden />
                Approval passcode: <code className="rounded bg-white px-1.5 ring-1 ring-sky/30 py-0.5 font-mono text-fg">{me.demoPasscode}</code>
              </span>
            </div>
          )}

          <main className="relative flex-1">
            <div className="grid-bg pointer-events-none absolute inset-x-0 top-0 -z-10 h-72 opacity-60" aria-hidden />
            <div key={pathname} className="mx-auto w-full max-w-6xl animate-fade-up px-4 py-8 sm:px-6 lg:px-10 lg:py-10">
              {children}
            </div>
          </main>
        </div>
        <Toaster />
      </div>
    </WalletProvider>
  );
}

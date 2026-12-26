"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, CircleDashed, CircleSlash, Clock3, ShieldCheck, ShieldX, X, XCircle } from "lucide-react";
import type { ActionStatus, CheckResult, Decision } from "@/lib/engine";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

/* ---------------- Brand ---------------- */

export function LogoMark({ className = "h-7 w-7" }: { className?: string }) {
  // Unique per instance: a shared id breaks when the first copy is display:none.
  const id = `lm-${useId().replace(/:/g, "")}`;
  const paint = `url(#${id})`;
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#48a8d8" />
          <stop offset="1" stopColor="#1f6fa8" />
        </linearGradient>
      </defs>
      <path
        d="M16 2.5 4.5 6.8v8.6c0 7 4.9 12.4 11.5 14.1 6.6-1.7 11.5-7.1 11.5-14.1V6.8L16 2.5Z"
        fill={paint}
        opacity="0.16"
        stroke={paint}
        strokeWidth="1.6"
      />
      <path d="M10.5 16.2 14.4 20l7.1-8" fill="none" stroke={paint} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2.5 font-semibold tracking-[0.18em] text-[15px]">
      <LogoMark />
      SENTINEL
    </Link>
  );
}

/* ---------------- Status ---------------- */

const decisionMeta: Record<Decision, { label: string; cls: string; Icon: typeof ShieldCheck }> = {
  allow: { label: "Allowed", cls: "text-allow bg-allow/10 border-allow/25", Icon: ShieldCheck },
  require_approval: { label: "Needs approval", cls: "text-hold bg-hold/10 border-hold/25", Icon: Clock3 },
  deny: { label: "Denied", cls: "text-deny bg-deny/10 border-deny/25", Icon: ShieldX },
};

export function DecisionBadge({ decision }: { decision: Decision }) {
  const m = decisionMeta[decision];
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium", m.cls)}>
      <m.Icon className="h-3.5 w-3.5" aria-hidden />
      {m.label}
    </span>
  );
}

const statusMeta: Record<ActionStatus, { label: string; cls: string }> = {
  executed: { label: "Executed", cls: "text-allow bg-allow/10 border-allow/25" },
  pending_approval: { label: "Awaiting approval", cls: "text-hold bg-hold/10 border-hold/25" },
  denied: { label: "Blocked", cls: "text-deny bg-deny/10 border-deny/25" },
  rejected: { label: "Rejected", cls: "text-deny bg-deny/10 border-deny/25" },
  executing: { label: "Executing on Sui", cls: "text-cyan bg-cyan/10 border-cyan/25" },
  failed: { label: "Execution failed", cls: "text-deny bg-deny/10 border-deny/25" },
  expired: { label: "Approval expired", cls: "text-subtle bg-ink-700/60 border-ink-600" },
};

export function StatusBadge({ status }: { status: ActionStatus }) {
  const m = statusMeta[status];
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium", m.cls)}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
      {m.label}
    </span>
  );
}

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "accent" | "cyan" }) {
  const cls = {
    neutral: "text-muted bg-fg/[0.04] border-fg/10",
    accent: "text-accent bg-accent/10 border-accent/25",
    cyan: "text-cyan bg-cyan/10 border-cyan/25",
  }[tone];
  return <span className={cx("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", cls)}>{children}</span>;
}

export function CheckTrace({ checks, compact = false }: { checks: CheckResult[]; compact?: boolean }) {
  return (
    <ol className="space-y-1.5" aria-label="Policy checks">
      {checks.map((c) => {
        const Icon = { pass: CheckCircle2, fail: XCircle, flag: Clock3, skip: CircleDashed }[c.status];
        const tone = { pass: "text-allow", fail: "text-deny", flag: "text-hold", skip: "text-subtle" }[c.status];
        const word = { pass: "passed", fail: "failed", flag: "flagged", skip: "skipped" }[c.status];
        return (
          <li key={c.id} className="flex items-start gap-2.5 text-sm">
            <Icon className={cx("mt-0.5 h-4 w-4 shrink-0", tone)} aria-hidden />
            <div className="min-w-0">
              <span className={cx("font-medium", c.status === "skip" ? "text-subtle" : "text-fg")}>{c.label}</span>
              <span className="sr-only"> {word}</span>
              {!compact && <p className="text-muted text-[13px] leading-snug">{c.detail}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/* ---------------- Layout pieces ---------------- */

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({
  title,
  body,
  action,
  showCompanion = true,
}: {
  title: string;
  body: ReactNode;
  action?: ReactNode;
  showCompanion?: boolean;
}) {
  return (
    <div className="panel flex flex-col items-center px-6 py-12 text-center">
      {showCompanion ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src="/brand/yeti-face.webp"
          alt=""
          width={72}
          height={72}
          className="mb-4 h-[72px] w-[72px] rounded-2xl border border-fg/10 opacity-90"
        />
      ) : (
        <CircleSlash className="mb-4 h-8 w-8 text-subtle" aria-hidden />
      )}
      <h3 className="font-medium">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-muted">{body}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function LoadingBlock({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" role="status" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skeleton h-16" />
      ))}
    </div>
  );
}

export function Meter({ value, reserved = 0, max }: { value: number; reserved?: number; max: number }) {
  const pct = (n: number) => `${Math.min(100, Math.max(0, (n / Math.max(max, 1)) * 100))}%`;
  return (
    <div className="relative h-2 overflow-hidden rounded-full bg-ink-700" aria-hidden>
      <div className="absolute inset-y-0 left-0 rounded-full bg-hold/60" style={{ width: pct(value + reserved) }} />
      <div className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-accent to-cyan" style={{ width: pct(value) }} />
    </div>
  );
}

/* ---------------- Modal ---------------- */

export function Modal({
  open,
  onClose,
  title,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={cx(
        "glass m-auto w-[calc(100%-2rem)] rounded-2xl p-0 text-fg backdrop:bg-navy/30 backdrop:backdrop-blur-sm",
        wide ? "max-w-3xl" : "max-w-lg",
      )}
    >
      {open && (
        <div className="max-h-[85vh] overflow-y-auto">
          <div className="sticky top-0 z-10 flex items-center justify-between border-b hairline bg-white/90 px-6 py-4 backdrop-blur">
            <h2 className="font-semibold">{title}</h2>
            <button className="rounded-md p-1 text-muted hover:bg-fg/5 hover:text-fg" onClick={onClose} aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="p-6">{children}</div>
        </div>
      )}
    </dialog>
  );
}

/* ---------------- Toasts ---------------- */

type Toast = { id: number; tone: "success" | "error" | "info"; text: string };
let toastId = 0;
const toastListeners = new Set<(t: Toast) => void>();

export function toast(text: string, tone: Toast["tone"] = "success") {
  const t = { id: ++toastId, tone, text };
  toastListeners.forEach((l) => l(t));
}

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const l = (t: Toast) => {
      setItems((xs) => [...xs.slice(-2), t]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== t.id)), 4200);
    };
    toastListeners.add(l);
    return () => {
      toastListeners.delete(l);
    };
  }, []);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(380px,calc(100%-2rem))] flex-col gap-2" aria-live="polite">
      {items.map((t) => (
        <div
          key={t.id}
          className={cx(
            "glass pointer-events-auto animate-fade-up rounded-xl px-4 py-3 text-sm",
            t.tone === "success" && "border-allow/30",
            t.tone === "error" && "border-deny/40",
          )}
        >
          <div className="flex items-start gap-2.5">
            {t.tone === "success" && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-allow" aria-hidden />}
            {t.tone === "error" && <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-deny" aria-hidden />}
            {t.tone === "info" && <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-hold" aria-hidden />}
            <span>{t.text}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------------- Time ---------------- */

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  // Past events can look slightly "future" when the ticking clock lags the server.
  if (abs < 45 || (diff > 0 && diff < 90)) return "just now";
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

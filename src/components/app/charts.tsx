"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Clock3, Table2, XCircle } from "lucide-react";
import { cx } from "@/components/ui";
import {
  actionSpends,
  evaluate,
  formatMoney,
  policyBands,
  type ActionRecord,
  type Agent,
  type Decision,
  type SentinelState,
} from "@/lib/engine";

/* Validated on the white chart surface (#ffffff, light mode): lightness band,
   chroma and 3:1 contrast pass. allow↔hold sits in the 6–8 CVD band, so stacks
   also use 2px gaps, an icon legend and a table view. */
export const VIZ = {
  spend: "#1f6fa8",
  allow: "#17865a",
  hold: "#b57a0c",
  deny: "#d0435a",
  grid: "rgb(16 41 61 / 0.07)",
  axis: "#75879a",
  surface: "#ffffff",
};

const DAY = 864e5;

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const compact = (n: number, currency: string) => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(n);
  } catch {
    return `${n} ${currency}`;
  }
};

const dayLabel = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export type Range = 7 | 14 | 30 | 0;

export function RangeFilter({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div role="group" aria-label="Time range" className="inline-flex rounded-lg border hairline bg-ink-950/40 p-0.5">
      {([7, 14, 30, 0] as Range[]).map((r) => (
        <button
          key={r}
          onClick={() => onChange(r)}
          aria-pressed={value === r}
          className={cx(
            "rounded-md px-2.5 py-1 text-xs transition-colors",
            value === r ? "bg-accent/20 text-fg" : "text-muted hover:text-fg",
          )}
        >
          {r === 0 ? "All" : `${r}D`}
        </button>
      ))}
    </div>
  );
}

function ChartCard({
  title,
  subtitle,
  actions,
  children,
  table,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  table: ReactNode;
}) {
  const [showTable, setShowTable] = useState(false);
  return (
    <section className="panel p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">{title}</h3>
          {subtitle && <div className="mt-0.5 text-xs text-muted">{subtitle}</div>}
        </div>
        <div className="flex items-center gap-2">
          {actions}
          <button
            className={cx("rounded-lg border hairline p-1.5 text-muted hover:text-fg", showTable && "border-accent/40 text-fg")}
            onClick={() => setShowTable((s) => !s)}
            aria-pressed={showTable}
            title={showTable ? "Show chart" : "Show as table"}
            aria-label={showTable ? "Show chart" : "Show as table"}
          >
            <Table2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {showTable ? <div className="max-h-72 overflow-auto">{table}</div> : children}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Spend vs budget                                                     */
/* ------------------------------------------------------------------ */

interface SpendPoint {
  t: number;
  total: number;
  record: ActionRecord;
}

export function SpendChart({
  agent,
  state,
  now,
  onSelect,
}: {
  agent: Agent;
  state: SentinelState;
  now: number;
  onSelect: (actionId: string) => void;
}) {
  const [range, setRange] = useState<Range>(14);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const cur = agent.policy.currency;

  const all = useMemo(() => {
    const executed = state.actions
      .filter((r) => r.request.agentId === agent.id && r.status === "executed" && actionSpends(r.request.type) && r.execution)
      .sort((a, b) => a.execution!.executedAt.localeCompare(b.execution!.executedAt));
    const points: SpendPoint[] = [];
    for (const record of executed) {
      const total = (points.at(-1)?.total ?? 0) + (record.request.amount ?? 0);
      points.push({ t: new Date(record.execution!.executedAt).getTime(), total, record });
    }
    return points;
  }, [state.actions, agent.id]);

  const start = range === 0 ? Math.min(new Date(agent.createdAt).getTime(), all[0]?.t ?? now) : now - range * DAY;
  const before = [...all].reverse().find((p) => p.t < start)?.total ?? 0;
  const points = all.filter((p) => p.t >= start);

  const H = 220;
  const M = { top: 14, right: 16, bottom: 26, left: 56 };
  const w = Math.max(width, 280);
  const iw = w - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const yMax = niceMax(Math.max(agent.policy.budget, agent.spent + agent.reserved) * 1.05);
  const x = (t: number) => M.left + ((t - start) / Math.max(now - start, 1)) * iw;
  const y = (v: number) => M.top + ih - (v / yMax) * ih;

  // Step path: flat until each execution, then jump.
  let d = `M${x(start)},${y(before)}`;
  let last = before;
  for (const p of points) {
    d += ` H${x(p.t)} V${y(p.total)}`;
    last = p.total;
  }
  d += ` H${x(now)}`;
  const area = `${d} V${y(0)} H${x(start)} Z`;

  const xTicks = Array.from({ length: 5 }, (_, i) => start + ((now - start) * i) / 4);
  const yTicks = Array.from({ length: 5 }, (_, i) => (yMax * i) / 4);
  const hp = hover !== null ? points[hover] : null;

  function onMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!points.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(points[i].t) - px) < Math.abs(x(points[best].t) - px)) best = i;
    setHover(Math.abs(x(points[best].t) - px) < 40 ? best : null);
  }

  const supplierName = (id?: string) => state.suppliers.find((s) => s.id === id)?.name ?? "—";

  return (
    <ChartCard
      title="Spend against budget"
      subtitle={
        <>
          {formatMoney(agent.spent, cur)} spent · {formatMoney(agent.reserved, cur)} reserved · budget {formatMoney(agent.policy.budget, cur)}
        </>
      }
      actions={<RangeFilter value={range} onChange={setRange} />}
      table={
        <table className="w-full text-xs">
          <thead className="text-left text-subtle">
            <tr>
              <th className="py-1.5 font-medium">Executed</th>
              <th className="py-1.5 font-medium">Supplier</th>
              <th className="py-1.5 text-right font-medium">Amount</th>
              <th className="py-1.5 text-right font-medium">Cumulative</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.record.request.id} className="border-t hairline">
                <td className="py-1.5">{new Date(p.t).toLocaleString()}</td>
                <td className="py-1.5">{supplierName(p.record.request.supplierId)}</td>
                <td className="py-1.5 text-right font-mono">{formatMoney(p.record.request.amount ?? 0, cur)}</td>
                <td className="py-1.5 text-right font-mono">{formatMoney(p.total, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div ref={ref} className="relative">
        {width > 0 && (
          <svg
            width={w}
            height={H}
            role="img"
            aria-label={`Cumulative spend over time, ${formatMoney(agent.spent, cur)} of ${formatMoney(agent.policy.budget, cur)}`}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onClick={() => hp && onSelect(hp.record.request.id)}
            className={hp ? "cursor-pointer" : undefined}
          >
            {yTicks.map((v) => (
              <g key={v}>
                <line x1={M.left} x2={w - M.right} y1={y(v)} y2={y(v)} stroke={VIZ.grid} />
                <text x={M.left - 8} y={y(v)} dy="0.32em" textAnchor="end" fontSize={11} fill={VIZ.axis}>
                  {compact(v, cur)}
                </text>
              </g>
            ))}
            {xTicks.map((t, i) => (
              <text key={t} x={x(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"} fontSize={11} fill={VIZ.axis}>
                {dayLabel(t)}
              </text>
            ))}

            <path d={area} fill={VIZ.spend} opacity={0.14} />
            <path d={d} fill="none" stroke={VIZ.spend} strokeWidth={2} strokeLinejoin="round" />

            {agent.reserved > 0 && (
              <g>
                <rect
                  x={x(now) - 10}
                  width={8}
                  y={y(last + agent.reserved)}
                  height={Math.max(2, y(last) - y(last + agent.reserved) - 2)}
                  rx={3}
                  fill={VIZ.hold}
                />
                <text x={x(now) - 16} y={y(last + agent.reserved)} dy="0.9em" textAnchor="end" fontSize={11} fill="#10293d">
                  {compact(agent.reserved, cur)} reserved
                </text>
              </g>
            )}

            <line
              x1={M.left}
              x2={w - M.right}
              y1={y(agent.policy.budget)}
              y2={y(agent.policy.budget)}
              stroke="#10293d"
              strokeDasharray="4 4"
              strokeWidth={1}
            />
            <text x={M.left + 6} y={y(agent.policy.budget)} dy="-0.5em" fontSize={11} fill="#10293d">
              Budget {compact(agent.policy.budget, cur)}
            </text>

            {points.map((p, i) => (
              <circle
                key={p.record.request.id}
                cx={x(p.t)}
                cy={y(p.total)}
                r={hover === i ? 5 : 3}
                fill={VIZ.spend}
                stroke={VIZ.surface}
                strokeWidth={2}
              />
            ))}
            {hp && <line x1={x(hp.t)} x2={x(hp.t)} y1={M.top} y2={M.top + ih} stroke="#75879a" strokeWidth={1} strokeDasharray="2 3" />}
          </svg>
        )}
        {hp && (
          <div
            className="glass pointer-events-none absolute z-10 w-56 rounded-xl px-3 py-2 text-xs"
            style={{
              left: Math.min(Math.max(x(hp.t) - 112, 0), w - 224),
              top: Math.max(y(hp.total) - 96, 0),
            }}
          >
            <div className="text-subtle">{new Date(hp.t).toLocaleString()}</div>
            <div className="mt-1 font-medium">
              +{formatMoney(hp.record.request.amount ?? 0, cur)} · {supplierName(hp.record.request.supplierId)}
            </div>
            <div className="truncate text-muted">{hp.record.request.description || "—"}</div>
            <div className="mt-1 font-mono">Total {formatMoney(hp.total, cur)}</div>
            <div className="mt-1 text-cyan">Click to open the record</div>
          </div>
        )}
        {points.length === 0 && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-muted">No executed spend in this range.</p>
        )}
      </div>
    </ChartCard>
  );
}

/* ------------------------------------------------------------------ */
/* Decisions per day                                                   */
/* ------------------------------------------------------------------ */

const DECISIONS: { id: Decision; label: string; color: string; Icon: typeof CheckCircle2 }[] = [
  { id: "allow", label: "Allowed", color: VIZ.allow, Icon: CheckCircle2 },
  { id: "require_approval", label: "Held for approval", color: VIZ.hold, Icon: Clock3 },
  { id: "deny", label: "Denied", color: VIZ.deny, Icon: XCircle },
];

export function DecisionChart({
  agent,
  state,
  now,
  onSelectDay,
}: {
  agent: Agent;
  state: SentinelState;
  now: number;
  onSelectDay?: (dayStart: number) => void;
}) {
  const [range, setRange] = useState<Range>(14);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);

  const days = useMemo(() => {
    const spendActions = state.actions.filter((r) => r.request.agentId === agent.id && actionSpends(r.request.type));
    const first = spendActions.length ? Math.min(...spendActions.map((r) => new Date(r.request.createdAt).getTime())) : now;
    const n = range === 0 ? Math.max(1, Math.ceil((now - first) / DAY)) : range;
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const out = Array.from({ length: n }, (_, i) => {
      const s = today.getTime() - (n - 1 - i) * DAY;
      return { start: s, allow: 0, require_approval: 0, deny: 0 } as Record<Decision, number> & { start: number };
    });
    for (const r of spendActions) {
      const t = new Date(r.request.createdAt).getTime();
      const bucket = out.find((b) => t >= b.start && t < b.start + DAY);
      if (bucket) bucket[r.evaluation.decision]++;
    }
    return out;
  }, [state.actions, agent.id, range, now]);

  const H = 200;
  const M = { top: 10, right: 8, bottom: 26, left: 32 };
  const w = Math.max(width, 280);
  const iw = w - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const maxCount = Math.max(1, ...days.map((d) => d.allow + d.require_approval + d.deny));
  const yMax = Math.max(4, Math.ceil(maxCount / 2) * 2);
  const slot = iw / days.length;
  const bw = Math.max(4, Math.min(28, slot * 0.6));
  const y = (v: number) => (v / yMax) * ih;
  const totals = DECISIONS.map((dd) => days.reduce((n, d) => n + d[dd.id], 0));
  const labelEvery = Math.ceil(days.length / 7);
  const hd = hover !== null ? days[hover] : null;

  return (
    <ChartCard
      title="Firewall decisions per day"
      subtitle="Spending requests only, by the decision made at request time"
      actions={<RangeFilter value={range} onChange={setRange} />}
      table={
        <table className="w-full text-xs">
          <thead className="text-left text-subtle">
            <tr>
              <th className="py-1.5 font-medium">Day</th>
              {DECISIONS.map((d) => (
                <th key={d.id} className="py-1.5 text-right font-medium">
                  {d.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.start} className="border-t hairline">
                <td className="py-1.5">{dayLabel(d.start)}</td>
                {DECISIONS.map((dd) => (
                  <td key={dd.id} className="py-1.5 text-right font-mono">
                    {d[dd.id]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Legend">
        {DECISIONS.map((d, i) => (
          <li key={d.id} className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: d.color }} aria-hidden />
            <d.Icon className="h-3 w-3" aria-hidden />
            {d.label} <span className="font-mono text-fg">{totals[i]}</span>
          </li>
        ))}
      </ul>
      <div ref={ref} className="relative">
        {width > 0 && (
          <svg width={w} height={H} role="img" aria-label="Stacked bars of allowed, held and denied requests per day" onPointerLeave={() => setHover(null)}>
            {[0, yMax / 2, yMax].map((v) => (
              <g key={v}>
                <line x1={M.left} x2={w - M.right} y1={M.top + ih - y(v)} y2={M.top + ih - y(v)} stroke={VIZ.grid} />
                <text x={M.left - 8} y={M.top + ih - y(v)} dy="0.32em" textAnchor="end" fontSize={11} fill={VIZ.axis}>
                  {v}
                </text>
              </g>
            ))}
            {days.map((d, i) => {
              const cx0 = M.left + slot * i + slot / 2;
              let acc = 0;
              const segs = DECISIONS.filter((dd) => d[dd.id] > 0);
              return (
                <g key={d.start}>
                  {hover === i && <rect x={M.left + slot * i} y={M.top} width={slot} height={ih} fill="rgb(16 41 61 / 0.04)" />}
                  {segs.map((dd, si) => {
                    const h = y(d[dd.id]);
                    const top = M.top + ih - acc - h;
                    acc += h;
                    const isTop = si === segs.length - 1;
                    const gap = si > 0 ? 2 : 0;
                    return (
                      <path
                        key={dd.id}
                        d={roundedTopRect(cx0 - bw / 2, top, bw, Math.max(1, h - gap), isTop ? 4 : 0)}
                        fill={dd.color}
                      />
                    );
                  })}
                  {i % labelEvery === 0 && (
                    <text x={cx0} y={H - 6} textAnchor="middle" fontSize={11} fill={VIZ.axis}>
                      {dayLabel(d.start)}
                    </text>
                  )}
                  <rect
                    x={M.left + slot * i}
                    y={M.top}
                    width={slot}
                    height={ih}
                    fill="transparent"
                    onPointerEnter={() => setHover(i)}
                    onClick={() => onSelectDay?.(d.start)}
                    className={onSelectDay ? "cursor-pointer" : undefined}
                  />
                </g>
              );
            })}
          </svg>
        )}
        {hd && (
          <div
            className="glass pointer-events-none absolute z-10 w-44 rounded-xl px-3 py-2 text-xs"
            style={{ left: Math.min(Math.max(M.left + slot * hover! + slot / 2 - 88, 0), w - 176), top: 0 }}
          >
            <div className="mb-1 text-subtle">{dayLabel(hd.start)}</div>
            {DECISIONS.map((dd) => (
              <div key={dd.id} className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm" style={{ background: dd.color }} aria-hidden />
                  {dd.label}
                </span>
                <span className="font-mono">{hd[dd.id]}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </ChartCard>
  );
}

function roundedTopRect(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

/* ------------------------------------------------------------------ */
/* What-if: decision zones                                             */
/* ------------------------------------------------------------------ */

/**
 * Shows the three decision zones for this agent right now (allow, needs
 * approval, deny) and lets you drag a test amount through them. Every
 * position runs the real policy engine; nothing is submitted.
 */
export function PolicySimulator({ agent, state, now }: { agent: Agent; state: SentinelState; now: number }) {
  const spendType = agent.policy.allowedActions.find((t) => actionSpends(t)) ?? "purchase.request";
  const approved = agent.policy.approvedSupplierIds;
  const [supplierId, setSupplierId] = useState(approved[0] ?? state.suppliers[0]?.id ?? "");
  const bands = policyBands(agent, state.actions, new Date(now));
  const cur = agent.policy.currency;
  const max = niceMax(Math.max(agent.policy.perActionLimit, agent.policy.approvalThreshold) * 1.3);
  const step = max >= 100 ? 10 : max >= 10 ? 0.5 : 0.05;
  const [amount, setAmount] = useState(() => Math.round((agent.policy.approvalThreshold * 0.5) / step) * step);
  const ev = evaluate(
    agent,
    {
      id: "whatif",
      agentId: agent.id,
      channel: agent.source === "external" ? "api" : "console",
      type: spendType,
      supplierId,
      amount,
    },
    state.suppliers,
    new Date(now),
    { history: state.actions },
  );
  const pct = (v: number) => `${Math.min(100, Math.max(0, (v / max) * 100))}%`;
  const meta = DECISIONS.find((d) => d.id === ev.decision)!;
  const failing = ev.checks.filter((c) => c.status === "fail" || c.status === "flag");
  const holdEnd = Math.max(bands.approvalAt, bands.hardCap);

  return (
    <section className="panel p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">What would happen if…</h3>
          <p className="mt-0.5 text-xs text-muted">
            Drag the amount. This runs the real policy engine against the agent&apos;s current budget; nothing is sent.
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-muted">
          Supplier
          <select className="field w-auto py-1 text-xs" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            {state.suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {approved.includes(s.id) ? "" : " (not approved)"}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="relative pt-7">
        {/* zones */}
        <div className="relative h-3 overflow-hidden rounded-full bg-fg/[0.04]" aria-hidden>
          <div className="absolute inset-y-0 left-0" style={{ width: pct(Math.min(bands.approvalAt, bands.hardCap)), background: VIZ.allow }} />
          {bands.hardCap >= bands.approvalAt && (
            <div
              className="absolute inset-y-0"
              style={{ left: `calc(${pct(bands.approvalAt)} + 2px)`, width: `calc(${pct(holdEnd - bands.approvalAt)} - 2px)`, background: VIZ.hold }}
            />
          )}
          <div className="absolute inset-y-0 right-0" style={{ left: `calc(${pct(bands.hardCap)} + 2px)`, background: VIZ.deny }} />
        </div>
        {/* thumb label */}
        <div
          className="pointer-events-none absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-md bg-ink-700 px-1.5 py-0.5 font-mono text-[11px]"
          style={{ left: pct(amount) }}
        >
          {formatMoney(amount, cur)}
        </div>
        <input
          type="range"
          min={0}
          max={max}
          step={step}
          value={amount}
          onChange={(e) => setAmount(Number(e.target.value))}
          aria-label="Test amount"
          aria-valuetext={`${formatMoney(amount, cur)}: ${meta.label}`}
          className="absolute inset-x-0 top-5 h-7 w-full cursor-pointer appearance-none bg-transparent accent-[#1f6fa8] [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-navy [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow"
        />
        <div className="relative mt-2 h-8 text-[11px] text-muted" aria-hidden>
          <span className="absolute left-0">0</span>
          <span className="absolute -translate-x-1/2 text-center" style={{ left: pct(bands.approvalAt) }}>
            {compact(bands.approvalAt, cur)}
            <br />
            approval
          </span>
          <span className="absolute -translate-x-1/2 text-center" style={{ left: pct(bands.hardCap) }}>
            {compact(bands.hardCap, cur)}
            <br />
            {bands.capBy === "budget" ? "budget left" : "action limit"}
          </span>
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {DECISIONS.map((d) => (
          <div
            key={d.id}
            className={cx(
              "rounded-xl border px-3 py-2 text-xs transition-colors",
              d.id === ev.decision ? "border-fg/25 bg-fg/[0.06]" : "hairline opacity-60",
            )}
          >
            <div className="flex items-center gap-1.5 font-medium">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: d.color }} aria-hidden />
              <d.Icon className="h-3.5 w-3.5" aria-hidden />
              {d.label}
            </div>
            <div className="mt-1 font-mono text-muted">
              {d.id === "allow" && `below ${formatMoney(Math.min(bands.approvalAt, bands.hardCap), cur)}`}
              {d.id === "require_approval" &&
                (bands.hardCap >= bands.approvalAt
                  ? `${formatMoney(bands.approvalAt, cur)} – ${formatMoney(bands.hardCap, cur)}`
                  : "unreachable right now")}
              {d.id === "deny" && `above ${formatMoney(bands.hardCap, cur)}`}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 rounded-xl border hairline bg-ink-950/40 p-3 text-sm" aria-live="polite">
        <span className="font-medium" style={{ color: meta.color === VIZ.hold ? "#9a6600" : meta.color === VIZ.deny ? "#c0394a" : "#17865a" }}>
          {meta.label}.
        </span>{" "}
        <span className="text-muted">{failing.length ? failing.map((c) => c.detail).join(" ") : "Every check passes."}</span>
      </div>
      {bands.capBy === "budget" && (
        <p className="mt-2 text-xs text-hold">
          The remaining budget ({formatMoney(bands.remaining, cur)}) is below the single-action limit, so it is the effective cap
          right now.
        </p>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Sparkline for agent cards                                           */
/* ------------------------------------------------------------------ */

export function Sparkline({ agent, state, now, days = 14 }: { agent: Agent; state: SentinelState; now: number; days?: number }) {
  const buckets = Array.from({ length: days }, () => 0);
  const start = now - days * DAY;
  for (const r of state.actions) {
    if (r.request.agentId !== agent.id || r.status !== "executed" || !actionSpends(r.request.type) || !r.execution) continue;
    const t = new Date(r.execution.executedAt).getTime();
    if (t < start) continue;
    buckets[Math.min(days - 1, Math.floor((t - start) / DAY))] += r.request.amount ?? 0;
  }
  const max = Math.max(...buckets, 1);
  const W = 120;
  const H = 32;
  const pts = buckets.map((v, i) => `${(i / (days - 1)) * W},${H - 2 - (v / max) * (H - 4)}`);
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-label={`Daily spend, last ${days} days`} role="img">
      <polyline points={`0,${H} ${pts.join(" ")} ${W},${H}`} fill={VIZ.spend} opacity={0.15} />
      <polyline points={pts.join(" ")} fill="none" stroke={VIZ.spend} strokeWidth={2} strokeLinejoin="round" />
    </svg>
  );
}

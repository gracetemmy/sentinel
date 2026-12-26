import { createAgent, decideApproval, submitAction, touchIntegration, type Ctx } from "./firewall";
import type { Integration, SentinelState, Supplier } from "./types";

/**
 * Starting data. Every value is an editable starting point, not a product
 * claim: budgets, limits, thresholds, suppliers and expiry can all be changed.
 * Supplier Sui addresses are demo payout addresses on testnet.
 */
export const DEMO_SUPPLIERS: Supplier[] = [
  {
    id: "sup_arcline",
    name: "Arcline Components",
    category: "Electronics",
    suiAddress: "0x6a1c3f0e9b2d4a7c8e5f1b3d9a0c2e4f6b8d0a1c3e5f7a9b1d3f5a7c9e1b3d5f",
  },
  {
    id: "sup_bluefield",
    name: "Bluefield Office Co.",
    category: "Office supplies",
    suiAddress: "0x2b4d6f8a0c1e3a5c7e9b1d3f5a7c9e0b2d4f6a8c0e1b3d5f7a9c1e3b5d7f9a0c",
  },
  {
    id: "sup_orbit",
    name: "Orbit Rack Systems",
    category: "Server hardware",
    suiAddress: "0x9e1b3d5f7a9c0e2b4d6f8a1c3e5f7b9d0a2c4e6f8b1d3a5c7e9f0b2d4a6c8e1f",
  },
  {
    id: "sup_kestrel",
    name: "Kestrel Freight",
    category: "Logistics",
    suiAddress: "0x4c6e8a0b2d4f6a8c1e3b5d7f9a0c2e4b6d8f1a3c5e7b9d0f2a4c6e8b1d3f5a7c",
  },
  {
    id: "sup_quickparts",
    name: "QuickParts Direct",
    category: "Electronics (unvetted)",
    suiAddress: "0x7f9a1c3e5b7d9f0a2c4e6b8d1f3a5c7e9b0d2f4a6c8e1b3d5f7a9c0e2b4d6f8a",
  },
  // Assignment 001: the construction company's suppliers.
  {
    id: "supplier_A",
    name: "Supplier A",
    category: "Construction materials",
    suiAddress: "0x2e6ad895dd5584e5a95ab0912c6b730d330a5cbc4c32fc41612ab030d2d9d5ab",
  },
  {
    id: "supplier_B",
    name: "Supplier B",
    category: "Construction materials",
    suiAddress: "0xeed33366fb012aa10ef1997066107015b9c612e5a7cdf68fcfa4f03efe2b09e0",
  },
  {
    id: "supplier_C",
    name: "Supplier C",
    category: "Construction materials",
    suiAddress: "0xb33e3331fc22cffebcab4fdb07e701408c8b2410bf7dbd6a54ca9ccedf2addae",
  },
];

/** Assignment 001 policy: $500 total, $250 per UTC day, approval at $100 and above, Supplier A and B, 7 days. */
export function assignmentPolicy(now: Date): import("./types").Policy {
  return {
    currency: "USD",
    budget: 500,
    dailyLimit: 250,
    perActionLimit: 500,
    approvalThreshold: 100,
    approvedSupplierIds: ["supplier_A", "supplier_B"],
    allowedActions: ["supplier.research", "purchase.request"],
    expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

/**
 * Procurement Agent Alpha: $500 account, $100 per transaction on its own
 * authority, owner approval above $100 (if every hard rule still passes),
 * $400 per day.
 */
export function alphaPolicy(now: Date): import("./types").Policy {
  return {
    currency: "USD",
    budget: 1000,
    dailyLimit: 400,
    perActionLimit: 100,
    overLimit: "approval",
    approvalThreshold: 100,
    approvalWhen: "above",
    approvedSupplierIds: ["supplier_A", "supplier_B"],
    allowedActions: ["supplier.research", "price.compare", "stock.check", "purchase_order.create", "payment.initiate"],
    expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

/** Procurement Agent Beta: $100 account, $200 per transaction, approval above $150, $300 per day. */
export function betaPolicy(now: Date): import("./types").Policy {
  return {
    currency: "USD",
    budget: 1000,
    dailyLimit: 300,
    perActionLimit: 200,
    approvalThreshold: 150,
    approvalWhen: "above",
    approvedSupplierIds: ["supplier_A", "supplier_B"],
    allowedActions: ["supplier.research", "price.compare", "stock.check", "purchase_order.create", "payment.initiate"],
    expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

export interface Product {
  supplierId: string;
  sku: string;
  item: string;
  unit: string;
  /** Price per unit in USD. */
  unitPrice: number;
  stock: number;
}

/** What the simulated supplier systems answer to search, price and stock queries. */
export const SUPPLIER_PRODUCTS: Product[] = [
  { supplierId: "supplier_A", sku: "A-CEM-25", item: "Portland cement", unit: "25 kg bag", unitPrice: 3, stock: 420 },
  { supplierId: "supplier_A", sku: "A-REB-12", item: "Rebar 12 mm", unit: "6 m length", unitPrice: 14, stock: 300 },
  { supplierId: "supplier_B", sku: "B-CEM-25", item: "Portland cement", unit: "25 kg bag", unitPrice: 3.2, stock: 60 },
  { supplierId: "supplier_B", sku: "B-BLK-60", item: "Concrete blocks", unit: "pallet of 60", unitPrice: 90, stock: 25 },
  { supplierId: "supplier_C", sku: "C-CEM-25", item: "Portland cement", unit: "25 kg bag", unitPrice: 2.7, stock: 900 },
];

export interface CatalogNeed {
  id: string;
  title: string;
  quotes: { supplierId: string; amount: number; note: string }[];
}

/** Supplier quotes the procurement agent "finds" during research in the console. */
export const DEMO_CATALOG: CatalogNeed[] = [
  {
    id: "need_toner",
    title: "Printer toner restock (12 cartridges)",
    quotes: [
      { supplierId: "sup_bluefield", amount: 240, note: "Next-day delivery" },
      { supplierId: "sup_quickparts", amount: 198, note: "Cheapest, unvetted seller" },
    ],
  },
  {
    id: "need_docks",
    title: "USB-C docking stations (24 units)",
    quotes: [
      { supplierId: "sup_arcline", amount: 864, note: "3-year warranty" },
      { supplierId: "sup_quickparts", amount: 690, note: "No warranty listed" },
    ],
  },
  {
    id: "need_servers",
    title: "Rack servers for staging (2 units)",
    quotes: [
      { supplierId: "sup_orbit", amount: 1840, note: "Includes rails and setup" },
      { supplierId: "sup_arcline", amount: 2150, note: "4-week lead time" },
    ],
  },
  {
    id: "need_cluster",
    title: "Full server cluster upgrade",
    quotes: [{ supplierId: "sup_orbit", amount: 3600, note: "Single bundled order" }],
  },
];

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export type KeyIssuer = () => Pick<Integration, "keyPrefix" | "keyCreatedAt"> & { key: string };

export interface SeedResult {
  state: SentinelState;
  /** API keys issued for external agents; the server stores their hashes. */
  keys: { agentId: string; key: string }[];
}

export function createSeedState(ctx: Ctx, issueKey: KeyIssuer): SeedResult {
  const c: Ctx = { ...ctx, actor: "system" };
  let state: SentinelState = { schema: 3, agents: [], suppliers: DEMO_SUPPLIERS, actions: [], audit: [] };
  const keys: SeedResult["keys"] = [];

  state = createAgent(
    state,
    {
      name: "Procurement Agent",
      description: "Researches suppliers and requests purchases for the operations team. Runs inside SENTINEL.",
      source: "dashboard",
      policy: {
        currency: "USD",
        budget: 30000,
        perActionLimit: 2500,
        approvalThreshold: 1000,
        approvedSupplierIds: ["sup_arcline", "sup_bluefield", "sup_orbit"],
        allowedActions: ["supplier.research", "purchase.request"],
        expiresAt: new Date(ctx.now.getTime() + 30 * DAY).toISOString(),
      },
    },
    c,
  ).state;

  const freightKey = issueKey();
  const freight = createAgent(
    state,
    {
      name: "Freight Payments Agent",
      description: "Built by an external developer. Settles shipping invoices by calling the SENTINEL API.",
      source: "external",
      policy: {
        currency: "USD",
        budget: 6000,
        perActionLimit: 1500,
        approvalThreshold: 500,
        approvedSupplierIds: ["sup_kestrel"],
        allowedActions: ["payment.initiate"],
        expiresAt: new Date(ctx.now.getTime() + 14 * DAY).toISOString(),
      },
    },
    c,
    freightKey,
  );
  state = freight.state;
  keys.push({ agentId: freight.agent.id, key: freightKey.key });

  state = createAgent(
    state,
    {
      name: "Sui Settlement Agent",
      description: "Pays approved suppliers in SUI from an on-chain vault. Anchor it on Sui with your wallet.",
      source: "dashboard",
      policy: {
        currency: "SUI",
        budget: 5,
        perActionLimit: 2,
        approvalThreshold: 1,
        approvedSupplierIds: ["sup_arcline", "sup_kestrel"],
        allowedActions: ["purchase.request", "payment.initiate"],
        expiresAt: new Date(ctx.now.getTime() + 30 * DAY).toISOString(),
      },
    },
    c,
  ).state;

  // The Sui demo agent: the integration plan's policy, scaled down 10× for the testnet faucet
  // (5 → 0.5 SUI budget, 1 → 0.1 max payment, 2 → 0.2 daily, approval above 0.5 → 0.05).
  state = createAgent(
    state,
    {
      name: "Agent Alpha · Sui",
      description: "Pays approved suppliers in SUI from its own on-chain vault. Register it on Sui from the Sui tab.",
      source: "dashboard",
      policy: {
        currency: "SUI",
        budget: 0.5,
        perActionLimit: 0.1,
        dailyLimit: 0.2,
        approvalThreshold: 0.05,
        approvalWhen: "above",
        overLimit: "block",
        approvedSupplierIds: ["supplier_A", "supplier_B"],
        allowedActions: ["payment.initiate"],
        expiresAt: new Date(ctx.now.getTime() + 30 * DAY).toISOString(),
      },
    },
    c,
  ).state;

  const assistantKey = issueKey();
  const assistant = createAgent(
    state,
    {
      name: "Procurement Assistant",
      description: "Assignment 001: buys construction materials for the construction company through the SENTINEL API.",
      source: "external",
      objective: "Buy construction materials",
      supplierCategories: ["Construction materials"],
      policy: assignmentPolicy(ctx.now),
    },
    c,
    assistantKey,
  );
  state = assistant.state;
  keys.push({ agentId: assistant.agent.id, key: assistantKey.key });

  // Two independent agents, each with its own account, permissions and policy.
  for (const spec of [
    {
      name: "Procurement Agent Alpha",
      description: "Construction materials procurement. Can pay up to $100 on its own; above that it needs the owner's approval.",
      objective: "Purchase 50 bags of cement from an approved supplier while respecting its spending policy.",
      policy: alphaPolicy(ctx.now),
      balance: 500,
    },
    {
      name: "Procurement Agent Beta",
      description: "Construction materials procurement. Can never spend more than the $100 in its own account.",
      objective: "Purchase materials from approved suppliers without exceeding the funds in its assigned account.",
      policy: betaPolicy(ctx.now),
      balance: 100,
    },
  ]) {
    const key = issueKey();
    const made = createAgent(
      state,
      {
        name: spec.name,
        description: spec.description,
        source: "external",
        objective: spec.objective,
        supplierCategories: ["Construction materials"],
        policy: spec.policy,
        openingBalance: spec.balance,
      },
      c,
      key,
    );
    state = made.state;
    keys.push({ agentId: made.agent.id, key: key.key });
  }

  return { state, keys };
}

/** Deterministic pseudo-random sequence so demo history is identical on every reset. */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * Demo workspace: the starting agents plus two weeks of activity, generated
 * by running real requests through the firewall at past timestamps.
 */
export function createDemoState(ctx: Ctx, issueKey: KeyIssuer): SeedResult {
  const seed = createSeedState({ ...ctx, now: new Date(ctx.now.getTime() - 14 * DAY) }, issueKey);
  let state = seed.state;
  // Seeded agents were created 14 days ago; give them expiries relative to *now*.
  state = {
    ...state,
    agents: state.agents.map((a) => ({
      ...a,
      policy: {
        ...a.policy,
        expiresAt: new Date(ctx.now.getTime() + (a.name === "Procurement Assistant" ? 7 : a.source === "external" ? 14 : 30) * DAY).toISOString(),
      },
    })),
  };
  const [proc, freight] = state.agents;
  const rand = lcg(20261218);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const at = (t: number): Ctx => ({ ...ctx, now: new Date(t), actor: undefined });
  const reviewers = ["Ada Okafor", "Sam Rivera"];
  const purchases = [
    { d: "Printer toner restock", s: "sup_bluefield", lo: 120, hi: 380 },
    { d: "Monitor arms (10)", s: "sup_arcline", lo: 300, hi: 720 },
    { d: "USB-C docks", s: "sup_arcline", lo: 520, hi: 940 },
    { d: "Office chairs", s: "sup_bluefield", lo: 650, hi: 980 },
    { d: "Staging servers", s: "sup_orbit", lo: 1100, hi: 2300 },
    { d: "Network switch", s: "sup_orbit", lo: 1000, hi: 1700 },
  ];
  const start = ctx.now.getTime() - 13 * DAY;

  for (let day = 0; day < 13; day++) {
    const dayStart = start + day * DAY + 9 * HOUR;
    const n = 1 + Math.floor(rand() * 3);
    for (let i = 0; i < n; i++) {
      const t = dayStart + i * 2.5 * HOUR + Math.floor(rand() * HOUR);
      const roll = rand();
      let input;
      if (roll < 0.1) {
        input = { s: "sup_quickparts", d: "Cheaper unvetted parts", amount: 150 + Math.round(rand() * 400) };
      } else if (roll < 0.16) {
        input = { s: "sup_orbit", d: "Full server cluster upgrade", amount: 3600 };
      } else {
        const p = pick(purchases);
        input = { s: p.s, d: p.d, amount: Math.round(p.lo + rand() * (p.hi - p.lo)) };
      }
      state = submitAction(state, { agentId: proc.id, channel: "console", type: "supplier.research", description: input.d }, at(t - 10 * 60 * 1000)).state;
      const r = submitAction(
        state,
        { agentId: proc.id, channel: "console", type: "purchase.request", supplierId: input.s, amount: input.amount, description: input.d },
        at(t),
      );
      state = r.state;
      if (r.record.status === "pending_approval") {
        {
          const decision = rand() < 0.75 ? "approved" : "rejected";
          state = decideApproval(
            state,
            r.record.request.id,
            decision,
            {
              name: pick(reviewers),
              note: decision === "approved" ? "Within quarterly plan." : "Not needed this quarter.",
            },
            at(t + (1 + rand() * 4) * HOUR),
          ).state;
        }
      }
    }

    if (rand() < 0.7) {
      const t = dayStart + 5 * HOUR + Math.floor(rand() * 3 * HOUR);
      const amount = rand() < 0.2 ? 600 + Math.round(rand() * 500) : 90 + Math.round(rand() * 380);
      const r = submitAction(
        state,
        {
          agentId: freight.id,
          channel: "api",
          type: "payment.initiate",
          supplierId: rand() < 0.08 ? "sup_quickparts" : "sup_kestrel",
          amount,
          description: `Invoice KF-${4400 + day * 7 + Math.floor(rand() * 6)}`,
        },
        at(t),
      );
      state = touchIntegration(r.state, freight.id, at(t));
      if (r.record.status === "pending_approval") {
        state = decideApproval(state, r.record.request.id, "approved", { name: pick(reviewers), note: "" }, at(t + 2 * HOUR)).state;
      }
    }
  }

  // Leave two recent purchases waiting in the approval queue.
  for (const [hoursAgo, s, amount, d] of [
    [3, "sup_orbit", 1840, "Rack servers for staging (2 units)"],
    [1, "sup_arcline", 1260, "Developer laptops (2)"],
  ] as const) {
    state = submitAction(
      state,
      { agentId: proc.id, channel: "console", type: "purchase.request", supplierId: s, amount, description: d },
      at(ctx.now.getTime() - hoursAgo * HOUR),
    ).state;
  }

  return { state, keys: seed.keys };
}

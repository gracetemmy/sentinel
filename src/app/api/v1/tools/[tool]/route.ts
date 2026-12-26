import { NextResponse, type NextRequest } from "next/server";
import { SUPPLIER_PRODUCTS, touchIntegration, type ActionType } from "@/lib/engine";
import { mutate } from "@/server/auth";
import { ctxFor, handleError, jsonError, publicAction, submitThroughFirewall } from "@/server/service";
import { authenticateAgent, readJson } from "@/server/v1";

const TOOLS: Record<string, ActionType> = {
  search_suppliers: "supplier.research",
  compare_prices: "price.compare",
  check_stock: "stock.check",
};

/**
 * POST /api/v1/tools/{search_suppliers | compare_prices | check_stock}
 * Research tools for agents. Every call is authorized and audited like any
 * other action; the answer comes from the simulated supplier systems.
 * Body: { query?: string, supplier_id?: string, quantity?: number, task_id?, idempotency_key? }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ tool: string }> }) {
  const auth = await authenticateAgent(req);
  if ("error" in auth) return auth.error;
  const { tool } = await params;
  const type = TOOLS[tool];
  if (!type) return jsonError(`Unknown tool. Use one of: ${Object.keys(TOOLS).join(", ")}.`, 404, { code: "UNKNOWN_TOOL" });
  const b = (await readJson(req)) ?? {};
  const query = typeof b.query === "string" ? b.query.slice(0, 80) : "";
  const supplierId = typeof b.supplier_id === "string" ? b.supplier_id.slice(0, 60) : undefined;
  const quantity = Number.isSafeInteger(b.quantity) && (b.quantity as number) > 0 ? (b.quantity as number) : undefined;

  try {
    await mutate(auth.workspaceId, (s) => ({ state: touchIntegration(s, auth.agent.id, ctxFor()), result: null }));
    const { state, record } = await submitThroughFirewall(
      auth.workspaceId,
      {
        agentId: auth.agent.id,
        type,
        supplierId,
        description: [tool.replace(/_/g, " "), query && `“${query}”`, quantity && `qty ${quantity}`].filter(Boolean).join(" "),
        taskId: typeof b.task_id === "string" ? b.task_id.slice(0, 60) : undefined,
        idempotencyKey: typeof b.idempotency_key === "string" ? b.idempotency_key : undefined,
      },
      "api",
      auth.agent.id,
    );
    const action = publicAction(record, state);
    if (record.evaluation.decision !== "allow") return NextResponse.json({ tool, action, results: null }, { status: 403 });

    const agent = state.agents.find((a) => a.id === auth.agent.id)!;
    const approved = new Set(agent.policy.approvedSupplierIds);
    const q = query.toLowerCase();
    const rows = SUPPLIER_PRODUCTS.filter((p) => (!q || p.item.toLowerCase().includes(q)) && (!supplierId || p.supplierId === supplierId)).map((p) => {
      const supplier = state.suppliers.find((x) => x.id === p.supplierId);
      return {
        supplier_id: p.supplierId,
        supplier_name: supplier?.name ?? p.supplierId,
        approved: approved.has(p.supplierId),
        sku: p.sku,
        item: p.item,
        unit: p.unit,
        unit_price_minor: Math.round(p.unitPrice * 100),
        currency: "USD",
        ...(tool !== "search_suppliers" ? { stock: p.stock } : {}),
        ...(quantity ? { total_minor: Math.round(p.unitPrice * 100) * quantity, in_stock: p.stock >= quantity } : {}),
      };
    });
    if (tool === "compare_prices") rows.sort((x, y) => x.unit_price_minor - y.unit_price_minor);
    return NextResponse.json({ tool, action, results: rows });
  } catch (e) {
    return handleError(e);
  }
}

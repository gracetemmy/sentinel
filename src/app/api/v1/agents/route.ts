import { NextResponse, type NextRequest } from "next/server";
import { createAgent } from "@/lib/engine";
import { mutate, newApiKey, storeApiKey } from "@/server/auth";
import { ctxFor, handleError, jsonError } from "@/server/service";
import { authenticateOwner, parsePolicyBody, publicAgent, readJson } from "@/server/v1";

/**
 * POST /api/v1/agents — the workspace owner registers an agent.
 * Body: { name, description?, objective?, supplier_categories?, opening_balance_minor?, policy? (see POST /api/v1/policies) }
 * opening_balance_minor gives the agent its own simulated account; payments are then also bounded by what it holds.
 * Without a policy the agent exists but every action is blocked (NO_ACTIVE_POLICY).
 * Returns the agent and its API key, shown once.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateOwner(req, "register a new agent");
  if ("error" in auth) return auth.error;
  const b = await readJson(req);
  if (!b) return jsonError("Body must be JSON.");
  if (typeof b.name !== "string" || !b.name.trim()) return jsonError("name is required.");
  try {
    const key = newApiKey();
    const policy = b.policy && typeof b.policy === "object" ? parsePolicyBody(b.policy as Record<string, unknown>) : undefined;
    const { state, result } = await mutate(auth.user.workspaceId, (s) => {
      const r = createAgent(
        s,
        {
          name: b.name as string,
          description: typeof b.description === "string" ? b.description.slice(0, 240) : "",
          source: "external",
          objective: typeof b.objective === "string" ? b.objective.slice(0, 200) : undefined,
          supplierCategories: Array.isArray(b.supplier_categories) ? (b.supplier_categories as unknown[]).map(String) : undefined,
          policy,
          openingBalance: typeof b.opening_balance_minor === "number" ? b.opening_balance_minor / 100 : undefined,
        },
        ctxFor(auth.user.name),
        key,
      );
      return { state: r.state, result: r.agent };
    });
    await storeApiKey(auth.user.workspaceId, result.id, key.key);
    return NextResponse.json({ ...publicAgent({ agent: result, state }), api_key: key.key }, { status: 201 });
  } catch (e) {
    return handleError(e);
  }
}

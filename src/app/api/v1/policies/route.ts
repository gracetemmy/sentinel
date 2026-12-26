import { NextResponse, type NextRequest } from "next/server";
import { updatePolicy } from "@/lib/engine";
import { mutate } from "@/server/auth";
import { ctxFor, handleError, jsonError } from "@/server/service";
import { authenticateOwner, parsePolicyBody, publicAgent, readJson } from "@/server/v1";

/**
 * POST /api/v1/policies — create and activate a new policy version for an agent.
 * Body: { agent_id, currency, total_budget_minor, daily_limit_minor?, max_purchase_minor?,
 *   approval_threshold_minor, approved_supplier_ids, allowed_actions?, expires_at? | expires_in_days? }
 * Requests already decided keep the version they were decided under.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateOwner(req, "change an agent's policy");
  if ("error" in auth) return auth.error;
  const b = await readJson(req);
  if (!b) return jsonError("Body must be JSON.");
  const agentId = typeof b.agent_id === "string" ? b.agent_id : "";
  if (!auth.state.agents.some((a) => a.id === agentId)) return jsonError("agent_id does not name an agent in this workspace.", 404, { code: "UNKNOWN_AGENT" });
  try {
    const policy = parsePolicyBody(b);
    const { state } = await mutate(auth.user.workspaceId, (s) => ({ state: updatePolicy(s, agentId, policy, ctxFor(auth.user.name)), result: null }));
    const agent = state.agents.find((a) => a.id === agentId)!;
    return NextResponse.json({ policy_version: agent.policyVersion, agent: publicAgent({ agent, state }) }, { status: 201 });
  } catch (e) {
    return handleError(e);
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { fromMinor, fundAgent } from "@/lib/engine";
import { checkPasscode, mutate } from "@/server/auth";
import { ctxFor, handleError, jsonError } from "@/server/service";
import { authenticateOwner, publicAgent, readJson } from "@/server/v1";

/**
 * POST /api/v1/agents/{id}/fund — the owner adds funds to an agent's simulated account.
 * Body: { amount_minor, passcode }. Agents can never call this: an agent key is
 * refused and the attempt is recorded in the audit trail.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateOwner(req, "add funds to an agent account");
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const agent = auth.state.agents.find((a) => a.id === id);
  if (!agent) return jsonError("Agent not found.", 404, { code: "UNKNOWN_AGENT" });
  const b = (await readJson(req)) ?? {};
  if (!Number.isSafeInteger(b.amount_minor) || (b.amount_minor as number) <= 0)
    return jsonError("amount_minor must be a positive integer in minor units.", 400, { code: "INVALID_AMOUNT" });
  const pass = await checkPasscode(auth.user.id, typeof b.passcode === "string" ? b.passcode : "");
  if (!pass.ok) return jsonError(pass.error, pass.status, { code: "passcode" });
  try {
    const amount = fromMinor(b.amount_minor as number, agent.policy.currency);
    const { state } = await mutate(auth.user.workspaceId, (s) => ({ state: fundAgent(s, id, amount, ctxFor(auth.user.name)), result: null }));
    return NextResponse.json(publicAgent({ agent: state.agents.find((a) => a.id === id)!, state }));
  } catch (e) {
    return handleError(e);
  }
}

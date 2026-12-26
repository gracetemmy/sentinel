import { NextResponse, type NextRequest } from "next/server";
import { jsonError, publicAction } from "@/server/service";
import { authenticateOwner } from "@/server/v1";

/** GET /api/v1/agents/{id}/actions — every request the agent made, newest first, with decision and execution status. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateOwner(req, "read owner-only agent details");
  if ("error" in auth) return auth.error;
  const { id } = await params;
  if (!auth.state.agents.some((a) => a.id === id)) return jsonError("Agent not found.", 404, { code: "UNKNOWN_AGENT" });
  const actions = auth.state.actions.filter((r) => r.request.agentId === id).map((r) => publicAction(r, auth.state));
  return NextResponse.json({ agent_id: id, actions });
}

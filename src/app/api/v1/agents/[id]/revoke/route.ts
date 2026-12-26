import { NextResponse, type NextRequest } from "next/server";
import { setAgentStatus } from "@/lib/engine";
import { mutate } from "@/server/auth";
import { ctxFor, handleError, jsonError } from "@/server/service";
import { authenticateOwner, publicAgent } from "@/server/v1";

/** POST /api/v1/agents/{id}/revoke — owner only. Revocation is permanent. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateOwner(req, "revoke an agent");
  if ("error" in auth) return auth.error;
  const { id } = await params;
  if (!auth.state.agents.some((a) => a.id === id)) return jsonError("Agent not found.", 404, { code: "UNKNOWN_AGENT" });
  try {
    const { state } = await mutate(auth.user.workspaceId, (s) => ({ state: setAgentStatus(s, id, "revoked", ctxFor(auth.user.name)), result: null }));
    return NextResponse.json(publicAgent({ agent: state.agents.find((a) => a.id === id)!, state }));
  } catch (e) {
    return handleError(e);
  }
}

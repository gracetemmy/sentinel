import { NextResponse, type NextRequest } from "next/server";
import { jsonError } from "@/server/service";
import { authenticateOwner, publicAgent } from "@/server/v1";

/** GET /api/v1/agents/{id} — the agent's status, active policy version and budget usage. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateOwner(req, "read owner-only agent details");
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const agent = auth.state.agents.find((a) => a.id === id);
  if (!agent) return jsonError("Agent not found.", 404, { code: "UNKNOWN_AGENT" });
  return NextResponse.json(publicAgent({ agent, state: auth.state }));
}

import { NextResponse, type NextRequest } from "next/server";
import { jsonError, publicAction } from "@/server/service";
import { authenticateAgent } from "@/server/v1";

/** GET /api/v1/actions/{id} — current status of one of the calling agent's requests. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateAgent(req);
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const record = auth.state.actions.find((a) => a.request.id === id && a.request.agentId === auth.agent.id);
  if (!record) return jsonError("No such action for this agent.", 404);
  return NextResponse.json(publicAction(record, auth.state));
}

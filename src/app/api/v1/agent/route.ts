import { NextResponse, type NextRequest } from "next/server";
import { authenticateAgent, publicAgent } from "@/server/v1";

/** GET /api/v1/agent — the calling agent's identity, policy and remaining budget. */
export async function GET(req: NextRequest) {
  const auth = await authenticateAgent(req);
  if ("error" in auth) return auth.error;
  return NextResponse.json(publicAgent(auth));
}

import { NextResponse, type NextRequest } from "next/server";
import { authenticateAgent } from "@/server/v1";

/** GET /api/v1/suppliers — known suppliers, flagged by whether this agent may pay them. */
export async function GET(req: NextRequest) {
  const auth = await authenticateAgent(req);
  if ("error" in auth) return auth.error;
  const approved = new Set(auth.agent.policy.approvedSupplierIds);
  return NextResponse.json({
    suppliers: auth.state.suppliers.map((s) => ({ id: s.id, name: s.name, category: s.category, approved: approved.has(s.id) })),
  });
}

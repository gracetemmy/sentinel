import type { NextRequest } from "next/server";
import { handleAuthorize } from "@/server/v1";

/**
 * POST /api/v1/actions/authorize — the agent asks permission to act.
 * Body: { agent_id?, task_id?, action_type, supplier_id?, amount_minor, currency?, idempotency_key, description? }
 * Returns { action_id, decision: ALLOW | REQUIRE_APPROVAL | BLOCK, reason_codes, policy_version, execution_status, approval_id, … }.
 */
export async function POST(req: NextRequest) {
  return handleAuthorize(req, false);
}

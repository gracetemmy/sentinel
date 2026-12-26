import { NextResponse, type NextRequest } from "next/server";
import { decideAsOwner, handleError, jsonError, publicAction } from "@/server/service";
import { authenticateOwner, readJson } from "@/server/v1";

/**
 * POST /api/v1/approvals/{approval_id}/approve — the workspace owner decides a held action.
 * Body: { passcode, payload_hash?, note? }. When payload_hash is sent it must equal the
 * hash the approval was bound to; a stale or altered payload is refused.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateOwner(req, "approve an approval");
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const b = (await readJson(req)) ?? {};
  if (typeof b.passcode !== "string") return jsonError("passcode is required.", 400, { code: "passcode" });
  try {
    const out = await decideAsOwner(auth.user, id, "approved", {
      passcode: b.passcode,
      note: typeof b.note === "string" ? b.note.slice(0, 300) : "",
      payloadHash: typeof b.payload_hash === "string" ? b.payload_hash : undefined,
    });
    if ("error" in out) return out.error;
    return NextResponse.json({ ...publicAction(out.record, out.state), signature: out.signature });
  } catch (e) {
    return handleError(e);
  }
}

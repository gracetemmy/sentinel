import type { NextRequest } from "next/server";
import { handleAuthorize } from "@/server/v1";

/** POST /api/v1/actions — same as /api/v1/actions/authorize, also accepting a decimal `amount` (SDK v0). */
export async function POST(req: NextRequest) {
  return handleAuthorize(req, true);
}

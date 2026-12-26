import { NextResponse, type NextRequest } from "next/server";
import { createDemoUser, createSession } from "@/server/auth";

/** Signs the visitor into a private, freshly seeded demo workspace. */
export async function POST(req: NextRequest) {
  const userId = await createDemoUser();
  const res = NextResponse.redirect(new URL("/app", req.url), 303);
  await createSession(res, userId);
  return res;
}

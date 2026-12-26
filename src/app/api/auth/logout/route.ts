import { NextResponse, type NextRequest } from "next/server";
import { destroySession } from "@/server/auth";

export async function POST(req: NextRequest) {
  const res = NextResponse.redirect(new URL("/login", req.url), 303);
  await destroySession(req, res);
  return res;
}

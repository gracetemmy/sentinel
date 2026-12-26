import { NextResponse, type NextRequest } from "next/server";
import { createSession, upsertGoogleUser } from "@/server/auth";
import { exchangeCode, GOOGLE_STATE_COOKIE, googleConfigured } from "@/server/google";

export async function GET(req: NextRequest) {
  const fail = (code: string) => {
    const res = NextResponse.redirect(new URL(`/login?error=${code}`, req.url));
    res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
    return res;
  };
  if (!googleConfigured()) return fail("google_not_configured");

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const [expectedState, verifier] = (req.cookies.get(GOOGLE_STATE_COOKIE)?.value ?? "").split(".");
  if (req.nextUrl.searchParams.get("error")) return fail("google_cancelled");
  if (!code || !state || !expectedState || state !== expectedState || !verifier) return fail("google_state");

  try {
    const profile = await exchangeCode(req, code, verifier);
    const userId = await upsertGoogleUser(profile);
    const res = NextResponse.redirect(new URL("/app", req.url));
    res.cookies.delete({ name: GOOGLE_STATE_COOKIE, path: "/api/auth/google" });
    await createSession(res, userId);
    return res;
  } catch (e) {
    console.error("Google sign-in failed:", e);
    return fail("google_failed");
  }
}

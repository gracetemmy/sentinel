import { NextResponse, type NextRequest } from "next/server";
import { randomToken } from "@/server/auth";
import { GOOGLE_STATE_COOKIE, googleClientId, googleConfigured, pkceChallenge, redirectUri } from "@/server/google";

export async function GET(req: NextRequest) {
  if (!googleConfigured()) return NextResponse.redirect(new URL("/login?error=google_not_configured", req.url));
  const state = randomToken(16);
  const verifier = randomToken(48);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: googleClientId()!,
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  const res = NextResponse.redirect(url);
  res.cookies.set(GOOGLE_STATE_COOKIE, `${state}.${verifier}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && !process.env.SENTINEL_INSECURE_COOKIES,
    path: "/api/auth/google",
    maxAge: 600,
  });
  return res;
}

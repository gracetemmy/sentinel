import "server-only";
import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";

/**
 * Google sign-in (OAuth 2.0 authorization code flow with PKCE).
 * Configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET; the redirect URI to
 * register in Google Cloud is `${APP_URL}/api/auth/google/callback`.
 */

export const GOOGLE_STATE_COOKIE = "sentinel_google_oauth";

/** Reads a setting without the stray spaces or line breaks that copy-paste into a dashboard can add. */
const setting = (name: string) => process.env[name]?.trim() || undefined;

export const googleClientId = () => setting("GOOGLE_CLIENT_ID");
const googleClientSecret = () => setting("GOOGLE_CLIENT_SECRET");

export function googleConfigured() {
  return !!(googleClientId() && googleClientSecret());
}

export function appOrigin(req: NextRequest) {
  return setting("APP_URL")?.replace(/\/$/, "") ?? req.nextUrl.origin;
}

export const redirectUri = (req: NextRequest) => `${appOrigin(req)}/api/auth/google/callback`;

export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export async function exchangeCode(req: NextRequest, code: string, verifier: string) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: googleClientId()!,
      client_secret: googleClientSecret()!,
      redirect_uri: redirectUri(req),
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error("Google rejected the sign-in code.");
  const tokens = (await res.json()) as { access_token?: string };
  if (!tokens.access_token) throw new Error("Google did not return an access token.");

  const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  if (!info.ok) throw new Error("Could not read your Google profile.");
  const p = (await info.json()) as { email?: string; email_verified?: boolean; name?: string; picture?: string };
  if (!p.email || p.email_verified === false) throw new Error("Your Google email address is not verified.");
  return { email: p.email.toLowerCase(), name: p.name || p.email, picture: p.picture };
}

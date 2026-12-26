import { NextResponse, type NextRequest } from "next/server";

/**
 * Fast redirect for signed-out visitors. This only checks that a session
 * cookie exists; every API call verifies the session itself.
 */
export function proxy(req: NextRequest) {
  const has = req.cookies.has("sentinel_session");
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/app") && !has) {
    return NextResponse.redirect(new URL("/login", req.url));
  }
  if (pathname === "/login" && has && !req.nextUrl.searchParams.has("error")) {
    return NextResponse.redirect(new URL("/app", req.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/app/:path*", "/login"],
};

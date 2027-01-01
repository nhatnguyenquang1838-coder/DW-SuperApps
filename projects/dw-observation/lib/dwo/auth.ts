import { createServerClient, type CookieMethodsServer } from "@supabase/ssr";

export function authRequired() {
  // Preserve isolated preview/test workflows. A browser cookie cannot opt out.
  return process.env.NODE_ENV === "production" ||
    !!(process.env.DWO_AUTH_URL || process.env.DWO_AUTH_PUBLISHABLE_KEY) ||
    (process.env.NODE_ENV !== "test" && (process.env.OBSERVATORY_DATA_SOURCE !== "fixture" || !!process.env.SUPABASE_URL));
}

export function authClient(cookies: CookieMethodsServer) {
  const url = process.env.DWO_AUTH_URL;
  const key = process.env.DWO_AUTH_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  return createServerClient(url, key, {
    cookies,
    cookieOptions: {
      httpOnly: true, sameSite: "lax", path: "/",
      secure: process.env.NODE_ENV === "production" || url.startsWith("https:"),
    },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });
}

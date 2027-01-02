import { authClient } from "./lib/dwo/auth";
import { NextRequest, NextResponse } from 'next/server';

export interface DevRouteEnvironment {
  readonly NODE_ENV?: string;
  readonly OBSERVATORY_DATA_SOURCE?: string;
}

/** Shared, fail-closed ingress rule for every /dev route. */
export function createDevRouteMiddleware(env: DevRouteEnvironment) {
  return (request: NextRequest): NextResponse | null => {
    const pathname = request.nextUrl.pathname;
    if (pathname === '/dev' || pathname.startsWith('/dev/')) {
      const selected = request.cookies.get('dwo-data-source')?.value;
      const fixture = selected === undefined
        ? env.OBSERVATORY_DATA_SOURCE === 'fixture'
        : selected === 'fixture';
      if (env.NODE_ENV === 'production' || !fixture) {
        return new NextResponse(null, { status: 404 });
      }
    }
    return null;
  };
}

export function middleware(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/dev")) {
    return createDevRouteMiddleware({
      NODE_ENV: process.env.NODE_ENV,
      OBSERVATORY_DATA_SOURCE: process.env.OBSERVATORY_DATA_SOURCE,
    })(request) ?? NextResponse.next();
  }

  return refreshSession(request);
}

async function refreshSession(request: NextRequest) {
  // Refresh the request and response together. Pages and API verify independently.
  let response = NextResponse.next({ request });
  try {
    const client = authClient({
      getAll: () => request.cookies.getAll(),
      setAll(changes, headers) {
        for (const { name, value } of changes) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of changes) response.cookies.set(name, value, options);
        for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
      },
    });
    await client?.auth.getUser();
  } catch {
    // Server-side session verification denies access when the provider is unavailable.
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: ['/dev/:path*', '/tasks/:path*', '/runs/:path*', '/dashboard', '/api/dwo/:path*'],
};

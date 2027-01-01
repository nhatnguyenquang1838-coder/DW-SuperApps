import { afterEach, describe, expect, it, vi } from "vitest";
import { hasSession, requireSession } from "@/lib/dwo/session";
import { signIn, signOut } from "@/app/login/actions";
import { authRequired } from "@/lib/dwo/auth";

const auth = vi.hoisted(() => ({
  getUser: vi.fn(), signInWithPassword: vi.fn(), signOut: vi.fn(),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth }) }));
vi.mock("next/headers", () => ({ cookies: () => ({}) }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw Error(path); } }));

describe("DWO session boundary", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
  it("denies missing configuration in production even in fixture mode", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("OBSERVATORY_DATA_SOURCE", "fixture");
    vi.stubEnv("DWO_AUTH_URL", "");
    expect(authRequired()).toBe(true);
    expect(await hasSession()).toBe(false);
    await expect(requireSession()).rejects.toThrow("/login");
  });
  it("requires provider verification and denies outages", async () => {
    vi.stubEnv("DWO_AUTH_URL", "https://example.invalid");
    vi.stubEnv("DWO_AUTH_PUBLISHABLE_KEY", "test");
    auth.getUser.mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce({ data: { user: null } })
      .mockResolvedValueOnce({ data: { user: { id: "test" } } });
    expect(await hasSession()).toBe(false);
    expect(await hasSession()).toBe(false);
    expect(await hasSession()).toBe(true);
  });
  it("redacts errors, redirects only for a session and logs out locally", async () => {
    vi.stubEnv("DWO_AUTH_URL", "https://example.invalid");
    vi.stubEnv("DWO_AUTH_PUBLISHABLE_KEY", "test");
    auth.signInWithPassword.mockRejectedValueOnce(Error("private"))
      .mockResolvedValueOnce({ data: {}, error: { code: "invalid_credentials" } })
      .mockResolvedValueOnce({ data: { session: {} } });
    const login = () => signIn(" user@example.com ", " pass ");
    expect(await login()).toBe("Sign-in unavailable. Try again.");
    expect(await login()).toBe("Invalid email or password.");
    await expect(login()).rejects.toThrow("/runs");
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "user@example.com", password: " pass " });
    auth.signOut.mockResolvedValue({ error: null });
    await expect(signOut()).rejects.toThrow("/login");
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});

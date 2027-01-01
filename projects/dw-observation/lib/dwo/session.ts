import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authClient, authRequired } from "./auth";

export function sessionClient(writable = false) {
  const jar = cookies();
  return authClient({
    getAll: () => jar.getAll(),
    setAll: changes => {
      // Server components are read-only. Middleware persists refreshes.
      if (writable) for (const { name, value, options } of changes) jar.set(name, value, options);
    },
  });
}

export async function hasSession() {
  if (!authRequired()) return true;
  try {
    const result = await sessionClient()?.auth.getUser();
    return !!result?.data.user && !result.error;
  } catch {
    return false;
  }
}

export async function requireSession() {
  if (!(await hasSession())) redirect("/login");
}

"use server";

import { redirect } from "next/navigation";
import { sessionClient } from "@/lib/dwo/session";

const unavailable = "Sign-in unavailable. Try again.";
const invalid = "Invalid email or password.";

export async function signIn(email: string, password: string): Promise<string> {
  if (typeof email !== "string" || typeof password !== "string" ||
      !email.trim() || !password.trim()) return invalid;
  try {
    const client = sessionClient(true);
    if (!client) return unavailable;
    const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error || !data.session) return error?.code === "invalid_credentials" ? invalid : unavailable;
  } catch {
    return unavailable;
  }
  redirect("/runs");
}

export async function signOut() {
  const client = sessionClient(true);
  if (client) {
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) throw new Error("Sign-out failed. Try again.");
  }
  redirect("/login");
}

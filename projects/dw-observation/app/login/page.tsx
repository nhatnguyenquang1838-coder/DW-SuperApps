"use client";

import { signIn } from "./actions";
import { useState, useRef, FormEvent } from "react";

export default function LoginPage() {
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState("");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isSubmitting) return;
    setFeedback("");
    const newErrors: { email?: string; password?: string } = {};
    if (!email.trim()) {
      newErrors.email = "Email is required";
    }
    if (!password.trim()) {
      newErrors.password = "Password is required";
    }
    setErrors(newErrors);
    if (newErrors.email || newErrors.password) {
      (newErrors.email ? emailInput : passwordInput).current?.focus();
      return;
    }
    setIsSubmitting(true);
    try {
      setFeedback(await signIn(email, password));
    } catch {
      setFeedback("Sign-in unavailable. Try again.");
    } finally {
      setPassword("");
      passwordInput.current?.focus();
      setIsSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-lg border border-edge p-8">
        <h1 className="text-2xl font-semibold mb-2">DW Run Observatory</h1>
        <p className="text-sm text-muted mb-6">Sign in to your account</p>
        <form aria-label="Sign in" aria-busy={isSubmitting} data-testid="login-form" onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="email" className="block text-sm font-medium mb-1">
              Email
            </label>
            <input
              ref={emailInput}
              aria-required="true"
              readOnly={isSubmitting}
              id="email"
              type="email" autoComplete="username" aria-invalid={!!errors.email} aria-describedby={errors.email ? "email-error" : undefined}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setFeedback("");
                if (errors.email) setErrors({ ...errors, email: undefined });
              }}
              className="w-full rounded border border-edge bg-transparent px-3 py-2 text-sm"
              placeholder="you@example.com"
            />
            {errors.email && (
              <p id="email-error" role="alert" className="mt-1 text-xs text-red-400">{errors.email}</p>
            )}
          </div>
          <div>
            <label htmlFor="password" className="block text-sm font-medium mb-1">
              Password
            </label>
            <input
              ref={passwordInput}
              aria-required="true"
              readOnly={isSubmitting}
              id="password"
              type="password" autoComplete="current-password" aria-invalid={!!errors.password} aria-describedby={errors.password ? "password-error" : undefined}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setFeedback("");
                if (errors.password) setErrors({ ...errors, password: undefined });
              }}
              className="w-full rounded border border-edge bg-transparent px-3 py-2 text-sm"
              placeholder="••••••••"
            />
            {errors.password && (
              <p id="password-error" role="alert" className="mt-1 text-xs text-red-400">{errors.password}</p>
            )}
          </div>
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
          >
            {isSubmitting ? "Signing in..." : "Sign in"}
          </button>
          {feedback && (
            <p role="alert" className="text-sm text-muted text-center">{feedback}</p>
          )}
        </form>
      </div>
    </div>
  );
}

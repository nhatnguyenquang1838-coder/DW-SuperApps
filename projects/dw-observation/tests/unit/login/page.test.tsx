import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import LoginPage from "@/app/login/page";

import { signIn } from "@/app/login/actions";
vi.mock("@/app/login/actions", () => ({ signIn: vi.fn() }));

describe("LoginPage (/login)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders DW Run Observatory login screen", () => {
    render(<LoginPage />);
    expect(screen.getByText("DW Run Observatory")).toBeTruthy();
    expect(screen.getByText("Sign in to your account")).toBeTruthy();
  });

  it("email and password controls present and correctly labelled", () => {
    render(<LoginPage />);
    const email = screen.getByLabelText(/email/i);
    const password = screen.getByLabelText(/password/i);
    expect(email).toBeTruthy();
    expect(password).toBeTruthy();
    expect(email.getAttribute("type")).toBe("email");
    expect(password.getAttribute("type")).toBe("password");
  });

  it("empty submit produces deterministic validation feedback", () => {
    render(<LoginPage />);
    fireEvent.submit(screen.getByTestId("login-form"));
    expect(screen.getByText("Email is required")).toBeTruthy();
    expect(screen.getByText("Password is required")).toBeTruthy();
    expect(screen.getByLabelText(/email/i)).toHaveFocus();
    expect(screen.getByLabelText(/email/i)).toHaveAccessibleDescription("Email is required");
    fireEvent.change(screen.getByLabelText(/email/i), {target: {value: "user@example.com"}});
    expect(screen.getByLabelText(/email/i)).toHaveAttribute("aria-invalid", "false");
    fireEvent.submit(screen.getByTestId("login-form"));
    expect(screen.getByLabelText(/password/i)).toHaveFocus();
  });


  it.each(["Invalid email or password.", "Sign-in unavailable. Try again."])(
    "reports %s and allows retry", async message => {
      vi.mocked(signIn).mockResolvedValueOnce(message);
      render(<LoginPage />);
      fireEvent.change(screen.getByLabelText(/email/i), {target: {value: "user@example.com"}});
      fireEvent.change(screen.getByLabelText(/password/i), {target: {value: " test "}});
      fireEvent.submit(screen.getByTestId("login-form"));
      expect(screen.getByRole("button", {name: "Signing in..."}).hasAttribute("disabled")).toBe(true);
      expect(screen.getByTestId("login-form")).toHaveAttribute("aria-busy", "true");
      expect(signIn).toHaveBeenCalledWith("user@example.com", " test ");
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(screen.getByLabelText(/password/i)).toHaveValue("");
      expect(screen.getByLabelText(/password/i)).not.toHaveAttribute("placeholder");
      expect(screen.getByLabelText(/password/i)).toHaveFocus();
      expect(screen.getByRole("button").hasAttribute("disabled")).toBe(false);
    });
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ signInWithOtp: vi.fn(), setSession: vi.fn() }));
const toastError = vi.hoisted(() => vi.fn());
const navigate = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ user: null as { id: string } | null }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  useNavigate: () => navigate,
  Link: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: session.user, loading: false }) }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn(), dismiss: vi.fn() } }));

import { Route } from "@/routes/auth";
import { BRAND } from "@/lib/brand";

const AuthPage = (Route as unknown as { options: { component: ComponentType } }).options.component;

function requestLink(email: string) {
  render(<AuthPage />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: "Email me a sign-in link" }));
}

beforeEach(() => {
  auth.signInWithOtp.mockReset();
  auth.setSession.mockReset();
  vi.unstubAllGlobals();
  toastError.mockReset();
  navigate.mockReset();
  session.user = null;
});

describe("/auth", () => {
  // The signed-in landing page is the tracking Overview; kept from the deleted landing test.
  it("sends a signed-in member from /auth to the Overview", () => {
    session.user = { id: "member" };
    render(<AuthPage />);
    expect(navigate).toHaveBeenCalledWith({ to: "/tracking" });
  });

  it("leads with the emailed sign-in link, and offers no sign-up", () => {
    render(<AuthPage />);
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByText(/password/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Email me a sign-in link" })).toBeTruthy();
    expect(screen.queryByText(/sign up/i)).toBeNull();
    expect(screen.queryByText(/google/i)).toBeNull();
  });

  it("never creates an account when sending the link", async () => {
    auth.signInWithOtp.mockResolvedValue({ error: null });
    requestLink(" owner@example.com ");
    await screen.findByRole("status");
    expect(auth.signInWithOtp).toHaveBeenCalledWith({
      email: "owner@example.com",
      options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}/auth` },
    });
  });

  it("tells an uninvited address it has no access", async () => {
    auth.signInWithOtp.mockResolvedValue({
      error: { code: "otp_disabled", message: "Signups not allowed for otp" },
    });
    requestLink("stranger@example.com");
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(`This email does not have access to ${BRAND.name}.`),
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});

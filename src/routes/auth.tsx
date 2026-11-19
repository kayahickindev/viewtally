import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { LANDING_PATH } from "@/lib/tracking/url-state";
import { rememberReturnPath, safeReturnPath, takeReturnPath } from "@/lib/auth-return";
import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Zap } from "lucide-react";
import { BRAND } from "@/lib/brand";

export const Route = createFileRoute("/auth")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => ({
    redirect: safeReturnPath(search.redirect) ?? undefined,
  }),
  head: () => ({ meta: [{ title: `Sign in | ${BRAND.name}` }] }),
  component: AuthPage,
});

// Sign-in is an emailed magic link for invited accounts only: open sign-ups are
// disabled on the Supabase project and shouldCreateUser keeps this page from
// creating accounts.
function AuthPage() {
  const navigate = useNavigate();
  // Read from the URL itself; validateSearch above keeps the router's copy clean.
  const redirect =
    typeof window === "undefined"
      ? undefined
      : (new URLSearchParams(window.location.search).get("redirect") ?? undefined);
  const { user, loading } = useAuth();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) navigate({ to: takeReturnPath(redirect) ?? LANDING_PATH });
  }, [user, loading, navigate, redirect]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    rememberReturnPath(redirect);
    try {
      const address = email.trim();
      const { error } = await supabase.auth.signInWithOtp({
        email: address,
        options: { shouldCreateUser: false, emailRedirectTo: `${window.location.origin}/auth` },
      });
      if (error) throw error;
      setSentTo(address);
    } catch (e: any) {
      toast.error(
        e?.code === "otp_disabled" || /signups not allowed/i.test(e?.message ?? "")
          ? `This email does not have access to ${BRAND.name}.`
          : (e?.message ?? "Something went wrong"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <main className="flex min-h-screen items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <Link
            to="/"
            className="mb-6 flex items-center justify-center gap-2 text-sm font-semibold"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-gradient-to-br from-primary to-primary-glow">
              <Zap className="h-4 w-4 text-primary-foreground" strokeWidth={2.5} />
            </span>
            {BRAND.name}
          </Link>
          <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
            <h2 className="text-2xl font-semibold tracking-tight">Welcome back</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Sign in to your {BRAND.name} workspace.
            </p>

            {sentTo ? (
              <p className="mt-5 text-sm" role="status">
                Check <span className="font-medium">{sentTo}</span> for a sign-in link.
              </p>
            ) : (
              <form onSubmit={submit} className="mt-5 space-y-4">
                <div>
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <Button type="submit" className="w-full" disabled={busy}>
                  {busy ? "Sending…" : "Email me a sign-in link"}
                </Button>
              </form>
            )}
          </div>
          <p className="mt-4 text-center text-xs text-muted-foreground">Access is by invitation.</p>
        </div>
      </main>
    </div>
  );
}

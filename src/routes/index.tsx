// The root sends a signed-in user to the tracker overview and everyone else to
// the sign-in page. The session lives in the browser, so the choice is made there.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { FullPageLoader } from "@/components/AppShell";
import { useAuth } from "@/lib/auth";
import { LANDING_PATH } from "@/lib/tracking/url-state";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (loading) return;
    navigate({ to: user ? LANDING_PATH : "/auth", replace: true });
  }, [loading, user, navigate]);

  return <FullPageLoader />;
}

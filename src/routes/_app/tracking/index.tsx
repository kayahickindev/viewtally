import { createFileRoute } from "@tanstack/react-router";
import { OverviewPage } from "@/components/tracking/overview/OverviewPage";

// The landing page, `/`. Filters live in memory and reset to Last 7 days on
// every visit, so this route keeps no search params.
export const Route = createFileRoute("/_app/tracking/")({
  component: () => <OverviewPage />,
});

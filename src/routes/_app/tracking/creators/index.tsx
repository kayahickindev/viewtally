import { createFileRoute, redirect } from "@tanstack/react-router";
import { validateCreatorsSearch } from "@/lib/tracking/url-state";

// /tracking/creators has no page of its own: it opens All Creators, keeping
// the week if the link names one.
export const Route = createFileRoute("/_app/tracking/creators/")({
  validateSearch: validateCreatorsSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/tracking/creators/all-creators", search, replace: true });
  },
});

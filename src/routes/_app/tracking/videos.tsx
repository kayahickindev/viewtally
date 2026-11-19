import { useEffect } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { TrackingPage } from "@/components/tracking/TrackingPage";
import { AllVideos } from "@/components/tracking/videos/AllVideos";
import { useWorkspace } from "@/lib/workspace";
import { validateVideosSearch, type VideosSearch } from "@/lib/tracking/url-state";

type VideosRouteSearch = VideosSearch & { asOf?: "day30"; state?: "loading" | "error" };

function validate(raw: Record<string, unknown>): VideosRouteSearch {
  return {
    ...validateVideosSearch(raw),
    // "As of day 30", the payouts lens; it replaces any from/to range.
    ...(raw.asOf === "day30" ? { asOf: "day30" as const, from: undefined, to: undefined } : {}),
    // Screenshot hook for the loading and error states, as on /tracking/lab.
    ...(raw.state === "loading" || raw.state === "error" ? { state: raw.state } : {}),
  };
}

export const Route = createFileRoute("/_app/tracking/videos")({
  validateSearch: validate,
  component: VideosRoute,
});

function VideosRoute() {
  const { state, ...search } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { active } = useWorkspace();
  // Navigate()'s `prev` is the raw URL search, so every write re-validates it:
  // a value validateSearch dropped (?sort=bogus) leaves the URL.
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("sort");
    if (!raw || raw === validate({ sort: raw }).sort) return;
    navigate({ search: (prev) => validate(prev), replace: true });
  }, [navigate]);
  return (
    <TrackingPage crumbs={["All Videos"]}>
      {active?.id && (
        <AllVideos
          workspaceId={active.id}
          search={search}
          forceState={state}
          navigate={(patch, opts) =>
            navigate({
              search: (prev) => ({ ...validate(prev), ...patch }),
              replace: opts?.replace,
            })
          }
        />
      )}
    </TrackingPage>
  );
}

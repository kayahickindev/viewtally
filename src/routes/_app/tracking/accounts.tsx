// /tracking/accounts: All Accounts. The lens, its
// uploaded-in-range switch and the platform toggles live in the URL.

import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { TrackingPage } from "@/components/tracking/TrackingPage";
import { ACCOUNT_SORT_COLUMNS } from "@/components/tracking/SortBuilder";
import { AllAccounts, type AccountsSearch } from "@/components/tracking/accounts/AllAccounts";
import { formatPlatforms, parsePlatforms, validateLensSearch } from "@/lib/tracking/url-state";
import { useCanonicalSearch } from "@/lib/tracking/accounts-view";
import { useWorkspace } from "@/lib/workspace";

export function validateAccountsSearch(raw: Record<string, unknown>): AccountsSearch {
  const out: AccountsSearch = validateLensSearch(raw);
  const platforms = formatPlatforms(parsePlatforms(raw.platforms));
  if (platforms) out.platforms = platforms;
  // A header click writes ?sort=<column>; an unknown column is dropped.
  if (typeof raw.sort === "string" && ACCOUNT_SORT_COLUMNS.some((c) => c.id === raw.sort))
    out.sort = raw.sort;
  // ?uploadedOnly=true; it means nothing without a lens.
  if (out.from && (raw.uploadedOnly === true || raw.uploadedOnly === "true"))
    out.uploadedOnly = true;
  return out;
}

export const Route = createFileRoute("/_app/tracking/accounts")({
  validateSearch: validateAccountsSearch,
  component: AccountsRoute,
});

function AccountsRoute() {
  const { active } = useWorkspace();
  const navigate = useNavigate({ from: Route.fullPath });
  const search = useCanonicalSearch(Route.useSearch(), validateAccountsSearch, (s) =>
    navigate({ search: s, replace: true }),
  );
  return (
    <TrackingPage crumbs={["All Accounts"]}>
      {active?.id && (
        <AllAccounts
          workspaceId={active.id}
          search={search}
          navigate={(patch) =>
            navigate({ search: (s: AccountsSearch) => ({ ...s, ...patch }), replace: false })
          }
        />
      )}
    </TrackingPage>
  );
}

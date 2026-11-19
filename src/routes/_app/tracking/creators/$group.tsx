import { createFileRoute, Navigate } from "@tanstack/react-router";
import { CreatorsPage } from "@/components/tracking/creators/CreatorsPage";
import { useWeekOnLoad } from "@/components/tracking/use-week-on-load";
import { Skeleton } from "@/components/ui/skeleton";
import { useCreatorGroups } from "@/lib/tracking/shell-data";
import { creatorsWeek, validateCreatorsSearch } from "@/lib/tracking/url-state";
import { useWorkspace } from "@/lib/workspace";

// One creator group, picked in the sidebar by id. A link to a group this
// workspace does not have (an old imported name, say) opens All Creators.
export const Route = createFileRoute("/_app/tracking/creators/$group")({
  validateSearch: validateCreatorsSearch,
  component: CreatorGroup,
});

function CreatorGroup() {
  const { group: id } = Route.useParams();
  const search = Route.useSearch();
  const week = creatorsWeek(search);
  useWeekOnLoad(week);
  const { active } = useWorkspace();
  const groups = useCreatorGroups(active?.id);
  if (groups.isError || !groups.data)
    return groups.isError ? (
      <Navigate to="/tracking/creators/all-creators" search={search} replace />
    ) : (
      <Skeleton className="m-4 h-28 rounded-2xl" data-testid="creator-group-loading" />
    );
  const group = groups.data.find((g) => g.id === id);
  if (!group) return <Navigate to="/tracking/creators/all-creators" search={search} replace />;
  return <CreatorsPage week={week} group={group} />;
}

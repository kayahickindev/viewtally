import { createFileRoute } from "@tanstack/react-router";
import { CreatorsPage } from "@/components/tracking/creators/CreatorsPage";
import { useWeekOnLoad } from "@/components/tracking/use-week-on-load";
import { creatorsWeek, validateCreatorsSearch } from "@/lib/tracking/url-state";

export const Route = createFileRoute("/_app/tracking/creators/all-creators")({
  validateSearch: validateCreatorsSearch,
  component: AllCreators,
});

function AllCreators() {
  const week = creatorsWeek(Route.useSearch());
  useWeekOnLoad(week);
  return <CreatorsPage week={week} />;
}

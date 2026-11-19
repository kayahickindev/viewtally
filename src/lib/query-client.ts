import { QueryClient } from "@tanstack/react-query";

// StaleTime: 60s so navigating between pages within the same session reuses
// the cache instead of refetching. gcTime: 5min so back-navigation hits
// cache. We deliberately do NOT use a localStorage persister — the conditional
// Provider it required (`<PersistQueryClientProvider>` on client,
// `<QueryClientProvider>` on server) caused a React hydration mismatch that
// wiped React Query's cache on every page load.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

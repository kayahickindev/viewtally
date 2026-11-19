import { useInfiniteQuery, type QueryKey } from "@tanstack/react-query";
import { useMemo } from "react";

/** Lists page 100 rows at a time (`offset` steps of 100). */
export const PAGE_SIZE = 100;

export interface Page<T> {
  rows: T[];
  total: number;
}

/** The offset to ask for next, or undefined when every row is loaded. */
export function nextOffset<T>(pages: readonly Page<T>[], pageSize = PAGE_SIZE): number | undefined {
  const loaded = pages.reduce((n, p) => n + p.rows.length, 0);
  const last = pages[pages.length - 1];
  if (!last || last.rows.length < pageSize || loaded >= last.total) return undefined;
  return loaded;
}

/**
 * An offset-paged infinite query flattened for DataTable. Change the key
 * (filters, sort, lens) and paging restarts from offset 0.
 */
export function useOffsetInfinite<T>({
  queryKey,
  fetchPage,
  pageSize = PAGE_SIZE,
  enabled = true,
}: {
  queryKey: QueryKey;
  fetchPage: (offset: number, limit: number) => Promise<Page<T>>;
  pageSize?: number;
  enabled?: boolean;
}) {
  const q = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => fetchPage(pageParam, pageSize),
    getNextPageParam: (_last, pages) => nextOffset(pages, pageSize),
  });
  const rows = useMemo(() => q.data?.pages.flatMap((p) => p.rows) ?? [], [q.data]);
  return {
    rows,
    total: q.data?.pages[0]?.total,
    /** The first page as the API sent it, for fields beside rows and total. */
    firstPage: q.data?.pages[0],
    hasNextPage: q.hasNextPage,
    fetchNextPage: () => void q.fetchNextPage(),
    isFetchingNextPage: q.isFetchingNextPage,
    isLoading: q.isLoading,
    isError: q.isError,
    retry: () => void q.refetch(),
  };
}

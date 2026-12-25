/** React Query hooks: one place for query keys and cache updates. */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { jobLinksApi } from './jobLinks';
import type { BidStatus, JobLink, JobLinkDetail, JobLinksQuery, Page } from './types';

export const keys = {
  jobLinks: ['job-links'] as const,
  list: (query: JobLinksQuery) => ['job-links', 'list', query] as const,
  detail: (id: number) => ['job-links', 'detail', id] as const,
  meta: ['job-links', 'meta'] as const,
  stats: ['job-links', 'stats'] as const,
  runs: (page: number) => ['job-links', 'runs', page] as const,
};

export const useJobLinks = (query: JobLinksQuery) =>
  useQuery({ queryKey: keys.list(query), queryFn: () => jobLinksApi.list(query), placeholderData: keepPreviousData });

export const useJobLink = (id: number | null) =>
  useQuery({ queryKey: keys.detail(id ?? 0), queryFn: () => jobLinksApi.get(id!), enabled: id !== null });

export const useJobLinksMeta = () => useQuery({ queryKey: keys.meta, queryFn: jobLinksApi.meta, staleTime: 5 * 60_000 });

export const useJobLinksStats = () => useQuery({ queryKey: keys.stats, queryFn: jobLinksApi.stats, refetchInterval: 60_000 });

export const useFetchRuns = (page: number) =>
  useQuery({ queryKey: keys.runs(page), queryFn: () => jobLinksApi.runs(page), placeholderData: keepPreviousData });

/** Puts the saved job into every cached list and detail at once, then refreshes in the background. */
function useApplyJob() {
  const qc = useQueryClient();
  return (job: JobLink) => {
    qc.setQueriesData<Page<JobLink>>({ queryKey: ['job-links', 'list'] }, (page) =>
      page && { ...page, items: page.items.map((item) => (item.id === job.id ? { ...item, bid: job.bid, profiles: job.profiles } : item)) });
    qc.setQueryData<JobLinkDetail>(keys.detail(job.id), (detail) => detail && { ...detail, bid: job.bid, profiles: job.profiles });
  };
}

export function useUpdateBid() {
  const qc = useQueryClient();
  const apply = useApplyJob();
  return useMutation({
    mutationFn: ({ id, ...change }: { id: number; status?: BidStatus; notes?: string; profile_id?: number | null }) =>
      jobLinksApi.updateBid(id, change),
    onSuccess: (job) => {
      apply(job);
      qc.invalidateQueries({ queryKey: keys.stats });
      qc.invalidateQueries({ queryKey: keys.meta });
      qc.invalidateQueries({ queryKey: ['job-links', 'list'] });
    },
  });
}

/** Records that a job link was opened, for the chosen profile. */
export function useMarkOpened() {
  const qc = useQueryClient();
  const apply = useApplyJob();
  return useMutation({
    mutationFn: ({ id, profile_id }: { id: number; profile_id: number | null }) => jobLinksApi.opened(id, profile_id),
    onSuccess: (job) => {
      apply(job);
      qc.invalidateQueries({ queryKey: ['job-links', 'list'] });
    },
  });
}

/** Marks a job applied (or not) for a profile; applied also sets a "Not bid" or "Bidding" status to "Applied". */
export function useSetApplied() {
  const qc = useQueryClient();
  const apply = useApplyJob();
  return useMutation({
    mutationFn: ({ id, profile_id, applied }: { id: number; profile_id: number; applied: boolean }) =>
      jobLinksApi.setApplied(id, profile_id, applied),
    onSuccess: (job) => {
      apply(job);
      qc.invalidateQueries({ queryKey: keys.stats });
      qc.invalidateQueries({ queryKey: keys.meta });
      qc.invalidateQueries({ queryKey: ['job-links', 'list'] });
    },
  });
}

/** Removes jobs at once from every cached list, then refreshes lists, stats and filters. */
export function useRemoveJobs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: number[]) => jobLinksApi.remove(ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: ['job-links', 'list'] });
      const before = qc.getQueriesData<Page<JobLink>>({ queryKey: ['job-links', 'list'] });
      const gone = new Set(ids);
      qc.setQueriesData<Page<JobLink>>({ queryKey: ['job-links', 'list'] }, (page) => {
        if (!page) return page;
        const items = page.items.filter((item) => !gone.has(item.id));
        return { ...page, items, total: Math.max(0, page.total - (page.items.length - items.length)) };
      });
      return { before };
    },
    onError: (_error, _ids, context) => context?.before.forEach(([key, data]) => qc.setQueryData(key, data)),
    onSettled: (_data, _error, ids) => {
      ids.forEach((id) => qc.removeQueries({ queryKey: keys.detail(id) }));
      qc.invalidateQueries({ queryKey: ['job-links', 'list'] });
      qc.invalidateQueries({ queryKey: keys.stats });
      qc.invalidateQueries({ queryKey: keys.meta });
    },
  });
}

export function useBulkBid() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, status, profile_id }: { ids: number[]; status: BidStatus; profile_id?: number | null }) =>
      jobLinksApi.bulkBid(ids, status, profile_id),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.jobLinks }),
  });
}

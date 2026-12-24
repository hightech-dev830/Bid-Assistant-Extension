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
      page && { ...page, items: page.items.map((item) => (item.id === job.id ? { ...item, bid: job.bid } : item)) });
    qc.setQueryData<JobLinkDetail>(keys.detail(job.id), (detail) => detail && { ...detail, bid: job.bid });
  };
}

export function useUpdateBid() {
  const qc = useQueryClient();
  const apply = useApplyJob();
  return useMutation({
    mutationFn: ({ id, ...change }: { id: number; status?: BidStatus; notes?: string }) => jobLinksApi.updateBid(id, change),
    onSuccess: (job) => {
      apply(job);
      qc.invalidateQueries({ queryKey: keys.stats });
      qc.invalidateQueries({ queryKey: ['job-links', 'list'] });
    },
  });
}

export function useBulkBid() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, status }: { ids: number[]; status: BidStatus }) => jobLinksApi.bulkBid(ids, status),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.jobLinks }),
  });
}

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { trackerApi, type ApplicationsQuery, type AppStatus, type JobDetails, type NewApplication } from './tracker';

export const trackerKeys = {
  all: ['tracker'] as const,
  list: (query: ApplicationsQuery) => ['tracker', 'list', query] as const,
  detail: (id: number) => ['tracker', 'detail', id] as const,
  stats: ['tracker', 'stats'] as const,
  shot: (id: number, size: 'thumb' | 'full') => ['tracker-shot', id, size] as const,
  interviews: (days: number, profileId: number) => ['tracker', 'interviews', days, profileId] as const,
  sources: ['tracker', 'sources'] as const,
};

export const useInterviewStats = (days: number, profileId: number) =>
  useQuery({ queryKey: trackerKeys.interviews(days, profileId), queryFn: () => trackerApi.interviews(days, profileId), placeholderData: keepPreviousData });

export const useSources = () => useQuery({ queryKey: trackerKeys.sources, queryFn: trackerApi.sources, staleTime: 10 * 60_000 });

/** Adding, editing or removing an application changes the lists, the stats and the job links' bid status. */
function useRefreshAll() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: trackerKeys.all });
    qc.invalidateQueries({ queryKey: ['job-links'] });
    qc.invalidateQueries({ queryKey: ['admin', 'profiles'] });
  };
}

export function useAddApplication() {
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: (app: NewApplication) => trackerApi.add(app), onSuccess: refresh });
}

export function useEditDetails() {
  const refresh = useRefreshAll();
  return useMutation({ mutationFn: ({ id, change }: { id: number; change: Partial<JobDetails> }) => trackerApi.editDetails(id, change), onSuccess: refresh });
}

export function useRemoveApplication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => trackerApi.remove(id),
    onSuccess: (_data, id) => {
      // Everything but the removed application's own details, which are gone (the drawer closes).
      qc.invalidateQueries({ queryKey: trackerKeys.all, predicate: (q) => !(q.queryKey[1] === 'detail' && q.queryKey[2] === id) });
      qc.invalidateQueries({ queryKey: ['job-links'] });
      qc.invalidateQueries({ queryKey: ['admin', 'profiles'] });
    },
  });
}

export const useApplications = (query: ApplicationsQuery) =>
  useQuery({ queryKey: trackerKeys.list(query), queryFn: () => trackerApi.list(query), placeholderData: keepPreviousData });

export const useApplication = (id: number | null) =>
  useQuery({ queryKey: trackerKeys.detail(id ?? 0), queryFn: () => trackerApi.get(id!), enabled: id !== null });

export const useTrackerStats = () => useQuery({ queryKey: trackerKeys.stats, queryFn: trackerApi.stats, refetchInterval: 60_000 });

/** An object URL of the application's job screenshot; made when enabled (e.g. scrolled into view), freed when unused. */
export function useScreenshotUrl(id: number, size: 'thumb' | 'full', enabled = true) {
  const { data: blob, error, isLoading } = useQuery({
    queryKey: trackerKeys.shot(id, size),
    queryFn: () => trackerApi.screenshot(id, size),
    enabled,
    staleTime: Infinity,
    gcTime: size === 'full' ? 2 * 60_000 : 30 * 60_000,
    retry: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return { url, error, isLoading: enabled && isLoading };
}

export function useUpdateApplication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...change }: { id: number; status?: AppStatus; notes?: string }) => trackerApi.update(id, change),
    onSuccess: (_data, { id }) => {
      qc.invalidateQueries({ queryKey: trackerKeys.all });
      qc.invalidateQueries({ queryKey: trackerKeys.detail(id) });
      qc.invalidateQueries({ queryKey: ['job-links'] }); // the job links' bid status follows the application
    },
  });
}

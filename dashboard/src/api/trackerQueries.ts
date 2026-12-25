import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { trackerApi, type ApplicationsQuery, type AppStatus } from './tracker';

export const trackerKeys = {
  all: ['tracker'] as const,
  list: (query: ApplicationsQuery) => ['tracker', 'list', query] as const,
  detail: (id: number) => ['tracker', 'detail', id] as const,
  stats: ['tracker', 'stats'] as const,
  shot: (id: number, size: 'thumb' | 'full') => ['tracker-shot', id, size] as const,
};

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

import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { JobLinksQuery } from '../../api/types';
import { useProfileChoice } from './useProfileChoice';

export const FILTER_KEYS = ['q', 'bid_status', 'status', 'work_mode', 'job_type', 'source', 'company', 'keyword', 'salary', 'days', 'activity', 'hide_applied', 'sort'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export const PAGE_SIZE = 25;

/** Filters live in the address bar, so a filtered view can be bookmarked and Back works. */
export function useJobFilters() {
  const [params, setParams] = useSearchParams();
  const { profileId } = useProfileChoice();

  const get = useCallback((key: FilterKey | 'page') => params.get(key) ?? '', [params]);

  const query: JobLinksQuery = useMemo(() => {
    const status = params.get('status') ?? 'open'; // open jobs unless chosen otherwise
    return {
      q: params.get('q') ?? '',
      bid_status: params.get('bid_status') ?? '',
      status: status === 'all' ? '' : status,
      work_mode: params.get('work_mode') ?? '',
      job_type: params.get('job_type') ?? '',
      source: params.get('source') ?? '',
      company: params.get('company') ?? '',
      keyword: params.get('keyword') ?? '',
      salary: params.get('salary') === '1',
      days: Number(params.get('days')) || undefined,
      profile_id: profileId || undefined,
      activity: params.get('activity') ?? '',
      hide_applied: params.get('hide_applied') === '1',
      sort: params.get('sort') || 'newest',
      page: Math.max(1, Number(params.get('page')) || 1),
      page_size: PAGE_SIZE,
    };
  }, [params, profileId]);

  /** Changing a filter goes back to page 1. */
  const set = useCallback((changes: Partial<Record<FilterKey | 'page', string>>) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      if (!('page' in changes)) next.delete('page');
      return next;
    }, { replace: true });
  }, [setParams]);

  const clear = useCallback(() => setParams(new URLSearchParams(), { replace: true }), [setParams]);

  const active = FILTER_KEYS.filter((k) => k !== 'sort' && k !== 'q' && params.has(k)).length;

  return { query, get, set, clear, active };
}

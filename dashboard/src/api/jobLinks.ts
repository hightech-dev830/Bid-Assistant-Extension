import { api } from './client';
import type { BidStatus, FetchRun, JobLink, JobLinkDetail, JobLinksMeta, JobLinksQuery, JobLinksStats, Page } from './types';

export const jobLinksApi = {
  list: (query: JobLinksQuery) => api<Page<JobLink>>('GET', '/api/job-links', { params: { ...query } }),
  get: (id: number) => api<JobLinkDetail>('GET', `/api/job-links/${id}`),
  meta: () => api<JobLinksMeta>('GET', '/api/job-links/meta'),
  stats: () => api<JobLinksStats>('GET', '/api/job-links/stats', { params: { tz_offset_min: -new Date().getTimezoneOffset() } }),
  runs: (page: number, page_size = 20) => api<Page<FetchRun>>('GET', '/api/job-links/runs', { params: { page, page_size } }),
  /** An applied status set with profile_id marks the job applied for that profile. */
  updateBid: (id: number, change: { status?: BidStatus; notes?: string; profile_id?: number | null }) =>
    api<JobLink>('PUT', `/api/job-links/${id}/bid`, { body: change }),
  bulkBid: (ids: number[], status: BidStatus, profile_id?: number | null) =>
    api<{ updated: number }>('POST', '/api/job-links/bulk-bid', { body: { ids, status, profile_id } }),
  /** The job link was opened from the dashboard with this profile chosen (or none). */
  opened: (id: number, profile_id: number | null) => api<JobLink>('POST', `/api/job-links/${id}/opened`, { body: { profile_id } }),
  setApplied: (id: number, profile_id: number, applied: boolean) =>
    api<JobLink>('PUT', `/api/job-links/${id}/applied`, { body: { profile_id, applied } }),
  /** Removes jobs for good: the fetcher does not save them again. */
  remove: (ids: number[]) => api<{ removed: number }>('POST', '/api/job-links/bulk-remove', { body: { ids } }),
};

export const authApi = {
  login: (username: string, password: string) =>
    api<{ token: string; username: string }>('POST', '/api/auth/login', { body: { username, password } }),
  me: () => api<{ id: number; username: string }>('GET', '/api/me'),
};

import { api } from './client';
import type { BidStatus, FetchRun, JobLink, JobLinkDetail, JobLinksMeta, JobLinksQuery, JobLinksStats, Page } from './types';

export const jobLinksApi = {
  list: (query: JobLinksQuery) => api<Page<JobLink>>('GET', '/api/job-links', { params: { ...query } }),
  get: (id: number) => api<JobLinkDetail>('GET', `/api/job-links/${id}`),
  meta: () => api<JobLinksMeta>('GET', '/api/job-links/meta'),
  stats: () => api<JobLinksStats>('GET', '/api/job-links/stats', { params: { tz_offset_min: -new Date().getTimezoneOffset() } }),
  runs: (page: number, page_size = 20) => api<Page<FetchRun>>('GET', '/api/job-links/runs', { params: { page, page_size } }),
  updateBid: (id: number, change: { status?: BidStatus; notes?: string }) =>
    api<JobLink>('PUT', `/api/job-links/${id}/bid`, { body: change }),
  bulkBid: (ids: number[], status: BidStatus) => api<{ updated: number }>('POST', '/api/job-links/bulk-bid', { body: { ids, status } }),
  /** Removes jobs for good: the fetcher does not save them again. */
  remove: (ids: number[]) => api<{ removed: number }>('POST', '/api/job-links/bulk-remove', { body: { ids } }),
};

export const authApi = {
  login: (username: string, password: string) =>
    api<{ token: string; username: string }>('POST', '/api/auth/login', { body: { username, password } }),
  me: () => api<{ id: number; username: string }>('GET', '/api/me'),
};

/** Applications made with the extension, as the web dashboard shows them (backend routers/tracker.py). */
import { api, apiBlob } from './client';
import type { Page } from './types';

/** in_progress: resume being made or made, not sent; applied: the form was filled (counted as sent) or marked applied. */
export const APP_GROUPS = ['in_progress', 'applied', 'interview', 'offer', 'rejected'] as const;
export type AppGroup = (typeof APP_GROUPS)[number];

/** Statuses of an application (routers/applications.py STATUSES). */
export const APP_STATUSES = ['started', 'generating', 'stopped', 'generated', 'filled', 'applied', 'interview', 'offer', 'rejected', 'error'] as const;
export type AppStatus = (typeof APP_STATUSES)[number];

export interface TrackedApplication {
  id: number;
  status: AppStatus;
  group: AppGroup;
  stage: string;
  error: string;
  mode: string;
  profile_id: number;
  profile_name: string;
  job: { id: number; url: string; title: string; company: string; location: string; salary: string; is_remote: boolean | null; source: string };
  resume_name: string;
  resume_template: string | null;
  notes: string;
  autofill_total: number;
  autofill_filled: number;
  /** Files on disk: resume_pdf, resume_docx, cover_pdf, cover_docx, jd_screenshot. */
  files: string[];
  has_screenshot: boolean;
  created_at: string;
  /** When it was sent: marked applied, or else the first form fill. */
  sent_at: string | null;
  last_activity_at: string;
  /** Days since the last change, for sent applications with no answer yet. */
  waiting_days: number | null;
  /** Sent follow_up_days or more ago with no answer. */
  follow_up: boolean;
}

export interface TrackedApplicationDetail extends TrackedApplication {
  description: string;
  cover_letter: string;
  output_dir: string;
  file_names: Record<string, string>;
  events: { type: string; detail: Record<string, unknown>; created_at: string | null }[];
}

export interface ApplicationsPage extends Page<TrackedApplication> {
  follow_up_days: number;
  counts: Record<AppGroup, number>;
}

export interface ApplicationsQuery {
  q?: string;
  profile_id?: number;
  /** Comma-separated AppGroup values. */
  group?: string;
  days?: number;
  follow_up?: boolean;
  screenshot?: boolean;
  sort?: string;
  page?: number;
  page_size?: number;
}

export interface ProfileResults {
  id: number;
  name: string;
  total: number;
  in_progress: number;
  applied: number;
  interview: number;
  offer: number;
  rejected: number;
  sent: number;
  sent_7d: number;
  sent_30d: number;
  companies: number;
  follow_up: number;
  /** Interviews and offers per application sent; null before any was sent. */
  response_rate: number | null;
  /** Sent per day, last 14 days, oldest first. */
  daily: number[];
}

export interface TrackerStats {
  follow_up_days: number;
  profiles: ProfileResults[];
  totals: Partial<Record<AppGroup | 'total' | 'sent' | 'sent_7d' | 'sent_30d' | 'follow_up', number>>;
  sent_today: number;
  daily: { date: string; count: number }[];
}

export const trackerApi = {
  list: (query: ApplicationsQuery) => api<ApplicationsPage>('GET', '/api/tracker/applications', { params: { ...query } }),
  get: (id: number) => api<TrackedApplicationDetail>('GET', `/api/tracker/applications/${id}`),
  stats: () => api<TrackerStats>('GET', '/api/tracker/stats', { params: { tz_offset_min: -new Date().getTimezoneOffset() } }),
  screenshot: (id: number, size: 'thumb' | 'full') => apiBlob(`/api/tracker/applications/${id}/screenshot`, { size }),
  exportCsv: (query: ApplicationsQuery) => apiBlob('/api/tracker/export.csv', { ...query, page: undefined, page_size: undefined }),
  /** Status and notes, through the extension's own endpoint, which keeps the history. */
  update: (id: number, change: { status?: AppStatus; notes?: string }) => api<unknown>('PUT', `/api/applications/${id}`, { body: change }),
  /** A generated file (resume or cover letter) as base64. */
  file: (id: number, kind: string) => api<{ filename: string; mime: string; b64: string }>('GET', `/api/applications/${id}/files/${kind}`),
  /** Opens the resume pack folder in File Explorer on the computer the backend runs on. */
  openFolder: (id: number) => api<{ path: string }>('POST', `/api/applications/${id}/open-folder`),
};

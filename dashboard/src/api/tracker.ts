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
  /** platform: a readable board name for source (Greenhouse, Workday, a host name...). */
  job: { id: number; url: string; title: string; company: string; location: string; salary: string; is_remote: boolean | null; source: string; platform: string };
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
  /** Reached interview (or offer), even if rejected later; interview_at: when it first did. */
  interviewed: boolean;
  interview_at: string | null;
}

/** mode of an application added by hand on the dashboard (sent without the extension). */
export const EXTERNAL = 'external';
export const MANUAL_STATUSES = ['applied', 'interview', 'offer', 'rejected'] as const;

export interface JobDetails {
  title: string;
  company: string;
  url: string;
  source: string;
  location: string;
  salary: string;
  description: string;
  /** ISO date-time; when it was sent. */
  applied_at: string;
}

export interface NewApplication extends JobDetails {
  profile_id: number;
  status: (typeof MANUAL_STATUSES)[number];
  notes: string;
  /** Add it even when the profile already applied to the company. */
  force?: boolean;
}

/** One row of an interview-rate breakdown. */
export interface RateRow {
  label: string;
  sent: number;
  interviews: number;
  offers: number;
  rate: number | null;
  /** Fewer than InterviewStats.few applications: the rate says little. */
  few: boolean;
  to?: string;
}

export interface InterviewStats {
  days: number;
  profile_id: number;
  few: number;
  totals: {
    sent: number; answered: number; interviews: number; offers: number; rejected: number; no_answer: number;
    interview_rate: number | null; offer_rate: number | null; response_rate: number | null; rejection_rate: number | null;
    sent_per_interview: number | null;
  };
  funnel: { label: string; count: number }[];
  time_to_interview: { count: number; median: number | null; min: number | null; max: number | null; buckets: { label: string; count: number }[] };
  by_profile: RateRow[];
  by_platform: RateRow[];
  by_template: RateRow[];
  by_how: RateRow[];
  by_seniority: RateRow[];
  weekly: (Omit<RateRow, 'label' | 'to'> & { week: string })[];
  interviews: {
    id: number; title: string; company: string; profile_name: string; platform: string; status: AppStatus;
    sent_at: string | null; interview_at: string | null; days: number | null;
  }[];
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
  /** An application sent without the extension. 409 when the profile already applied to the company (unless force). */
  add: (app: NewApplication) => api<TrackedApplication>('POST', '/api/tracker/applications', { body: app }),
  editDetails: (id: number, change: Partial<JobDetails>) => api<TrackedApplication>('PUT', `/api/tracker/applications/${id}/details`, { body: change }),
  /** Only applications added by hand. */
  remove: (id: number) => api<{ ok: boolean }>('DELETE', `/api/tracker/applications/${id}`),
  sources: () => api<{ sources: string[] }>('GET', '/api/tracker/sources'),
  interviews: (days: number, profileId: number) =>
    api<InterviewStats>('GET', '/api/tracker/interviews', { params: { days, profile_id: profileId, tz_offset_min: -new Date().getTimezoneOffset() } }),
};

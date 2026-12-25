export const BID_STATUSES = ['new', 'bidding', 'applied', 'interview', 'offer', 'rejected', 'skipped'] as const;
export type BidStatus = (typeof BID_STATUSES)[number];

export interface Bid {
  status: BidStatus;
  /** manual: set on this dashboard; extension: follows the extension's application. */
  source: 'manual' | 'extension' | null;
  notes: string;
  application_id: number | null;
  changed_at: string | null;
}

export interface Salary {
  min: number | null;
  max: number;
  currency: string;
  period: string;
}

/** open; closed: left the company's job site; expired: dropped out of a job board's feed (may still be open). */
export type JobStatus = 'open' | 'closed' | 'expired';

export interface JobLink {
  id: number;
  /** Where the job link came from: greenhouse, lever, ashby, remoteok, … */
  source: string;
  source_label: string;
  /** The company's token on the source, or "feed" for a job board. */
  board: string;
  /** The job's id on its source. */
  job_id: string;
  company: string;
  /** The same company on every source. */
  company_key: string;
  title: string;
  url: string;
  /** The posting on the source (differs from url when the job is applied for on the company's own site). */
  source_url: string;
  location: string;
  department: string;
  work_mode: string;
  job_type: string;
  salary: Salary | null;
  keywords: string[];
  status: JobStatus;
  first_published: string | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
  closed_at: string | null;
  bid: Bid;
  /** The profiles that opened or applied for this job, or applied to its company for another job. */
  profiles: ProfileActivity[];
}

export interface ProfileActivity {
  /** null: opened with no profile chosen. */
  profile_id: number | null;
  profile: string;
  opened_at: string | null;
  applied_at: string | null;
  /** dashboard: marked here; extension: an application made with the extension. */
  applied_via: 'dashboard' | 'extension' | null;
  /** The profile applied to the same company for another job. */
  company_applied: { at: string | null; title: string; company: string; via: 'dashboard' | 'extension' } | null;
}

/** What the chosen profile (or any profile) did with a job link. */
export const ACTIVITIES = ['not_opened', 'opened', 'opened_not_applied', 'applied', 'not_applied'] as const;
export type Activity = (typeof ACTIVITIES)[number];

export interface ProfileOption {
  id: number;
  name: string;
  /** Companies applied to with this profile, on the dashboard or with the extension. */
  applied_companies: number;
}

export interface JobEvent {
  event: 'new' | 'updated' | 'closed' | 'expired' | 'reopened' | string;
  detail: Record<string, unknown>;
  created_at: string | null;
}

export interface LinkedApplication {
  id: number;
  status: string;
  profile_name: string;
  resume_name: string;
  created_at: string | null;
  applied_at: string | null;
}

export interface JobLinkDetail extends JobLink {
  description: string;
  salary_text: string;
  office: string;
  events: JobEvent[];
  application: LinkedApplication | null;
}

export interface Page<T> {
  total: number;
  page: number;
  page_size: number;
  items: T[];
  fetcher_ready: boolean;
}

export interface JobLinksMeta {
  bid_statuses: BidStatus[];
  work_modes: string[];
  job_types: string[];
  job_statuses: JobStatus[];
  sources: SourceCount[];
  companies: { key: string; company: string; count: number; sources: string[] }[];
  keywords: { keyword: string; count: number }[];
  profiles: ProfileOption[];
}

export interface SourceCount {
  source: string;
  label: string;
  /** true: companies' own job sites (Greenhouse, Lever, …); false: a job board of many companies. */
  company_site: boolean;
  count: number;
}

export interface SourceRunCounts {
  listed?: number;
  matched?: number;
  kept?: number;
  downloaded?: number;
  new?: number;
  updated?: number;
  closed?: number;
  expired?: number;
  reopened?: number;
  replaced?: number;
}

export interface FetchRun {
  id: number;
  started_at: string | null;
  finished_at: string | null;
  per_company: number;
  /** Job lists read: one per company, one per job board. */
  lists: number;
  lists_failed: number;
  /** Companies with open jobs after the run. */
  companies: number;
  jobs_listed: number;
  jobs_matched: number;
  jobs_kept: number;
  new: number;
  updated: number;
  closed: number;
  expired: number;
  reopened: number;
  replaced: number;
  per_source: Record<string, SourceRunCounts>;
  /** "source/board" -> error */
  errors: Record<string, string>;
}

export interface JobLinksStats {
  fetcher_ready: boolean;
  jobs: {
    total: number;
    open: number;
    closed: number;
    expired: number;
    companies: number;
    new_24h: number;
    new_7d: number;
    with_salary: number;
    open_not_bid: number;
  };
  bids: Record<BidStatus, number>;
  work_modes: Record<string, number>;
  /** Open jobs per source. */
  sources: SourceCount[];
  daily: { date: string; count: number }[];
  runs: FetchRun[];
}

/** Query string of GET /api/job-links. Empty values are left out. */
export interface JobLinksQuery {
  q?: string;
  bid_status?: string;
  status?: string;
  work_mode?: string;
  job_type?: string;
  source?: string;
  /** company_key */
  company?: string;
  keyword?: string;
  salary?: boolean;
  days?: number;
  /** The profile chosen on the page; activity and hide_applied are about it, or any profile when left out. */
  profile_id?: number;
  activity?: string;
  /** Leave out the companies already applied to. */
  hide_applied?: boolean;
  sort?: string;
  page?: number;
  page_size?: number;
}

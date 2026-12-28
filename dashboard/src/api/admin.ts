/** Profiles and their form questions, for the admin pages (backend routers/admin.py and routers/core.py). */
import { api } from './client';

export const INFO_PERSONAL: [key: string, label: string][] = [
  ['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email'], ['phone', 'Phone'], ['address', 'Street address'],
  ['city', 'City'], ['state', 'State / province'], ['zip', 'ZIP / postal code'], ['country', 'Country'],
];
export const INFO_LINKS: [key: string, label: string, placeholder: string][] = [
  ['linkedin', 'LinkedIn URL', 'https://www.linkedin.com/in/'], ['github', 'GitHub URL', 'https://github.com/'], ['website', 'Website / portfolio', 'https://'],
];

export interface Profile {
  id: number;
  name: string;
  info: Record<string, string>;
  deepseek_prompt: string;
  claude_prompt: string;
  resume_template: string;
  resume_template_mode: 'manual' | 'random';
  /** The uploaded initial resume's file name, empty when none. */
  resume_name: string;
  /** Why the profile cannot make resumes yet; empty when ready. */
  problems: string[];
}

export interface ProfileWithStats extends Profile {
  stats: { applications: number; sent: number; questions: number; unanswered: number; last_application_at: string | null };
}

export type ProfileChange = Partial<Pick<Profile, 'name' | 'info' | 'deepseek_prompt' | 'claude_prompt' | 'resume_template' | 'resume_template_mode'>>;

export interface ResumeTemplate { id: string; name: string; description: string; ats: boolean; font: string }

export const ANSWER_TYPES = [
  ['text', 'Short text'], ['textarea', 'Long text'], ['boolean', 'Yes or no'], ['select', 'Choose one'],
  ['multiselect', 'Choose several'], ['number', 'Number'], ['date', 'Date'],
] as const;
export type AnswerType = (typeof ANSWER_TYPES)[number][0];

export interface AnswerCell { id: number; answer: string; hits: number }

export interface Question {
  /** The question's normalized wording: the same question on every profile. */
  key: string;
  question: string;
  category: string;
  type: AnswerType;
  options: string[];
  /** profile id -> answer; a profile without the entry has not got the question. */
  answers: Record<string, AnswerCell>;
  /** An answer for every profile (no profile), rare. */
  shared: AnswerCell | null;
}

export interface QuestionsData {
  profiles: { id: number; name: string }[];
  categories: string[];
  types: AnswerType[];
  questions: Question[];
}

export interface NewQuestion {
  question: string;
  type: AnswerType;
  options: string[];
  category?: string;
  /** Default: every profile. */
  profile_ids?: number[];
  answers?: Record<string, string>;
}

export const adminApi = {
  profiles: () => api<ProfileWithStats[]>('GET', '/api/admin/profiles'),
  createProfile: (name: string) => api<Profile>('POST', '/api/profiles', { body: { name } }),
  updateProfile: (id: number, change: ProfileChange) => api<Profile>('PUT', `/api/profiles/${id}`, { body: change }),
  deleteProfile: (id: number) => api<{ ok: boolean }>('DELETE', `/api/profiles/${id}`),
  uploadResume: (id: number, filename: string, b64: string) =>
    api<Profile>('POST', `/api/profiles/${id}/base-resume`, { body: { filename, b64 } }),
  exportProfile: (id: number) => api<Record<string, unknown>>('GET', `/api/profiles/${id}/export`),
  importProfile: (data: unknown) => api<Profile>('POST', '/api/profiles/import', { body: data }),
  templates: (profileId: number) =>
    api<{ templates: ResumeTemplate[]; default: string }>('GET', '/api/templates', { params: { profile_id: profileId } }),
  previewTemplate: (profileId: number, template: string) =>
    api<{ filename: string; mime: string; b64: string }>('POST', '/api/templates/preview', { body: { profile_id: profileId, template } }),

  questions: () => api<QuestionsData>('GET', '/api/admin/questions'),
  addQuestion: (q: NewQuestion) => api<{ added: number; key: string }>('POST', '/api/admin/questions', { body: q }),
  editQuestion: (key: string, change: { question?: string; type?: AnswerType; options?: string[]; category?: string }) =>
    api<{ updated: number; key: string }>('PUT', '/api/admin/questions', { body: { key, ...change } }),
  deleteQuestion: (key: string, profile_ids?: number[]) =>
    api<{ deleted: number }>('POST', '/api/admin/questions/delete', { body: { key, profile_ids } }),
  copyAnswer: (key: string, from_profile_id: number, overwrite = false) =>
    api<{ copied: number }>('POST', '/api/admin/questions/copy', { body: { key, from_profile_id, overwrite } }),
  /** A profile's answer; the question is added to the profile when it lacks it. */
  setAnswer: (profileId: number, key: string, answer: string) =>
    api<AnswerCell>('POST', `/api/admin/answers/${profileId}`, { body: { key, answer } }),
};

/** A profile's email account, read to pick up codes sites email during an application (backend routers/mailboxes.py). */
export interface Mailbox {
  id: number;
  profile_id: number;
  profile_name: string;
  provider: 'gmail' | 'outlook';
  address: string;
  enabled: boolean;
  status: 'pending' | 'connected' | 'error';
  last_error: string;
  has_password: boolean;
  last_checked_at: string | null;
  last_code_at: string | null;
  /** Outlook while signing in: open verification_uri and enter user_code. */
  signin: { user_code: string; verification_uri: string; interval: number; expires_at: string } | null;
}

export const mailApi = {
  all: () => api<Mailbox[]>('GET', '/api/mailboxes'),
  ofProfile: (profileId: number) => api<Mailbox[]>('GET', `/api/profiles/${profileId}/mailboxes`),
  addGmail: (profileId: number, address: string, app_password: string) =>
    api<Mailbox>('POST', `/api/profiles/${profileId}/mailboxes`, { body: { provider: 'gmail', address, app_password } }),
  addOutlook: (profileId: number) => api<Mailbox>('POST', `/api/profiles/${profileId}/mailboxes`, { body: { provider: 'outlook' } }),
  connect: (id: number) => api<Mailbox>('POST', `/api/mailboxes/${id}/connect`),
  poll: (id: number) => api<Mailbox>('POST', `/api/mailboxes/${id}/poll`),
  check: (id: number) => api<Mailbox>('POST', `/api/mailboxes/${id}/check`),
  checkAll: () => api<Mailbox[]>('POST', '/api/mailboxes/check-all'),
  update: (id: number, change: { enabled?: boolean; address?: string; app_password?: string }) =>
    api<Mailbox>('PUT', `/api/mailboxes/${id}`, { body: change }),
  remove: (id: number) => api<{ ok: boolean }>('DELETE', `/api/mailboxes/${id}`),
  /** The Microsoft app (client) ID Outlook sign-in uses: a user setting. */
  msClientId: () => api<{ ms_client_id?: string }>('GET', '/api/settings').then((s) => s.ms_client_id ?? ''),
  setMsClientId: (ms_client_id: string) => api<{ ms_client_id?: string }>('PUT', '/api/settings', { body: { ms_client_id } }),
};

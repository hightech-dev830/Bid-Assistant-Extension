import type { AppGroup, AppStatus } from '../../api/tracker';

export const GROUP_LABEL: Record<AppGroup, string> = {
  in_progress: 'In progress', applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected',
};

export const STATUS_LABEL: Record<AppStatus, string> = {
  started: 'Started', generating: 'Making resume', stopped: 'Stopped', generated: 'Resume ready', filled: 'Form filled',
  applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', error: 'Error',
};

/** Colors of the bid status select, reused per group. */
export const GROUP_CLASS: Record<AppGroup, string> = {
  in_progress: 'bid-bidding', applied: 'bid-applied', interview: 'bid-interview', offer: 'bid-offer', rejected: 'bid-rejected',
};

export const FILE_LABEL: Record<string, string> = {
  resume_pdf: 'Resume PDF', resume_docx: 'Resume Word', cover_pdf: 'Cover letter PDF', cover_docx: 'Cover letter Word',
};

export const APP_SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'sent', label: 'Recently sent' },
  { value: 'waiting', label: 'Waiting longest' },
  { value: 'company', label: 'Company A–Z' },
];

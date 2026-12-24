import type { BidStatus } from '../../api/types';

export const BID_LABEL: Record<BidStatus, string> = {
  new: 'Not bid',
  bidding: 'Bidding',
  applied: 'Applied',
  interview: 'Interview',
  offer: 'Offer',
  rejected: 'Rejected',
  skipped: 'Skipped',
};

export const JOB_STATUS_LABEL: Record<string, string> = {
  open: 'Open', closed: 'Closed', expired: 'Expired',
};

export const WORK_MODE_LABEL: Record<string, string> = {
  remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site', unspecified: 'Not stated',
};

export const JOB_TYPE_LABEL: Record<string, string> = {
  full_time: 'Full-time', part_time: 'Part-time', contract: 'Contract', internship: 'Internship', temporary: 'Temporary',
};

export const SORT_OPTIONS = [
  { value: 'newest', label: 'Newest found' },
  { value: 'published', label: 'Newest posted' },
  { value: 'bid_updated', label: 'Bid updated' },
  { value: 'salary', label: 'Highest salary' },
  { value: 'company', label: 'Company A–Z' },
  { value: 'title', label: 'Title A–Z' },
];

export const DAYS_OPTIONS = [
  { value: '', label: 'Any time' },
  { value: '1', label: 'Last 24 hours' },
  { value: '3', label: 'Last 3 days' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
];

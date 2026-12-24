import type { Salary } from '../api/types';

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000], ['month', 2_592_000], ['week', 604_800], ['day', 86_400], ['hour', 3_600], ['minute', 60],
];

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—';
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return 'just now';
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function duration(from: string | null, to: string | null): string {
  if (!from || !to) return '—';
  const s = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export const num = (n: number | null | undefined) => (n ?? 0).toLocaleString();

function money(value: number, currency: string) {
  const symbol = { USD: '$', EUR: '€', GBP: '£', CAD: 'C$', AUD: 'A$' }[currency] ?? '';
  const amount = value >= 1000 ? `${Math.round(value / 1000)}k` : value.toLocaleString();
  return symbol ? `${symbol}${amount}` : `${amount} ${currency}`.trim();
}

const PERIOD: Record<string, string> = { year: '/yr', month: '/mo', hour: '/hr' };

export function salaryText(s: Salary | null): string {
  if (!s) return '';
  const high = money(s.max, s.currency);
  const range = s.min && s.min !== s.max ? `${money(s.min, s.currency)}–${high}` : high;
  return `${range}${PERIOD[s.period] ?? ''}`;
}

export const label = (value: string) => value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

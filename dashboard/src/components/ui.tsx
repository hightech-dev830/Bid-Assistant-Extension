import type { ReactNode } from 'react';
import type { BidStatus } from '../api/types';
import { BID_LABEL } from '../features/jobLinks/constants';
import { Icon, type IconName } from './Icon';

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <div className="spinner" role="status" aria-label={label} />;
}

export function Empty({ icon = 'search', title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={28} />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  return (
    <div className="error-box" role="alert">
      <Icon name="alert" />
      {error instanceof Error ? error.message : 'Something went wrong'}
    </div>
  );
}

export function BidBadge({ status }: { status: BidStatus }) {
  return <span className={`badge bid-${status}`}>{BID_LABEL[status]}</span>;
}

export function Tag({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'green' | 'red' | 'violet' | 'amber' }) {
  return <span className={`tag tag-${tone}`}>{children}</span>;
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className="pagination">
      <span className="muted">{from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()}</span>
      <div className="pagination-buttons">
        <button className="btn line sm" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <Icon name="chevronLeft" />
        </button>
        <span className="mono">{page} / {pages}</span>
        <button className="btn line sm" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
          <Icon name="chevronRight" />
        </button>
      </div>
    </div>
  );
}

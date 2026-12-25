import type { JobLink } from '../../api/types';
import { useRemoveJobs, useUpdateBid } from '../../api/queries';
import { Icon } from '../../components/Icon';
import { Tag } from '../../components/ui';
import { salaryText, shortDate, timeAgo } from '../../lib/format';
import { BidStatusSelect } from './BidStatusSelect';
import { JOB_STATUS_LABEL, JOB_TYPE_LABEL, WORK_MODE_LABEL } from './constants';
import { ProfileChips, useJobActions } from './profileActivity';

interface Props {
  items: JobLink[];
  selected: Set<number>;
  onSelect: (ids: Set<number>) => void;
  onOpen: (id: number) => void;
}

export function JobTable({ items, selected, onSelect, onOpen }: Props) {
  const update = useUpdateBid();
  const remove = useRemoveJobs();
  const actions = useJobActions();
  const allSelected = items.length > 0 && items.every((j) => selected.has(j.id));

  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelect(next);
  };
  const toggleAll = () => {
    const next = new Set(selected);
    items.forEach((j) => (allSelected ? next.delete(j.id) : next.add(j.id)));
    onSelect(next);
  };

  return (
    <div className="table-wrap">
      <table className="table jobs">
        <thead>
          <tr>
            <th className="col-check"><input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all on this page" /></th>
            <th>Job</th>
            <th>Work</th>
            <th>Salary</th>
            <th>Found</th>
            <th>Bid status</th>
            <th>Profiles</th>
            <th className="col-actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          {items.map((job) => (
            <tr key={job.id} className={[selected.has(job.id) && 'selected', actions.warning(job) && 'already'].filter(Boolean).join(' ')}
              onClick={() => onOpen(job.id)}>
              <td className="col-check" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={selected.has(job.id)} onChange={() => toggle(job.id)} aria-label={`Select ${job.title}`} />
              </td>
              <td className="col-job">
                <button className="job-title" onClick={(e) => { e.stopPropagation(); onOpen(job.id); }}>{job.title}</button>
                <div className="job-sub">
                  <strong>{job.company}</strong>
                  {job.location && <span>· {job.location}</span>}
                  <span className="muted" title={`Job link from ${job.source_label}`}>· {job.source_label}</span>
                  {job.status !== 'open' && <Tag tone={job.status === 'expired' ? 'amber' : 'red'}>{JOB_STATUS_LABEL[job.status] ?? job.status}</Tag>}
                  {job.bid.notes && <span className="note-dot" title={job.bid.notes}>· note</span>}
                </div>
              </td>
              <td className="nowrap">
                <div className="stack">
                  <span>{WORK_MODE_LABEL[job.work_mode] ?? job.work_mode}</span>
                  <span className="muted small">{JOB_TYPE_LABEL[job.job_type] ?? job.job_type}</span>
                </div>
              </td>
              <td className="nowrap">{salaryText(job.salary) || <span className="muted">—</span>}</td>
              <td className="nowrap" title={job.first_published ? `Posted ${shortDate(job.first_published)}` : undefined}>
                {timeAgo(job.first_seen_at)}
              </td>
              <td onClick={(e) => e.stopPropagation()}>
                <BidStatusSelect compact value={job.bid.status} disabled={update.isPending && update.variables?.id === job.id}
                  label={`Bid status of ${job.title}`} onChange={(status) => update.mutate({ id: job.id, status, profile_id: actions.profileId || null })} />
              </td>
              <td className="col-profiles"><ProfileChips job={job} profileId={actions.profileId} /></td>
              <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                <div className="actions">
                  <a className="icon-btn" href={job.url} target="_blank" rel="noreferrer" title="Open job page" aria-label={`Open ${job.title}`}
                    onClick={(e) => actions.onOpen(e, job)} onAuxClick={(e) => e.button === 1 && actions.onOpen(e, job)}>
                    <Icon name="external" />
                  </a>
                  <button className={`icon-btn applied-btn${actions.isApplied(job) ? ' on' : ''}`} aria-pressed={actions.isApplied(job)}
                    title={actions.appliedTitle(job)} aria-label={actions.appliedTitle(job)}
                    disabled={!actions.profileId || actions.byExtension(job) || (actions.applying.isPending && actions.applying.variables?.id === job.id)}
                    onClick={() => actions.toggleApplied(job)}>
                    <Icon name="check" />
                  </button>
                  <button className="icon-btn danger" title="Remove this job link" aria-label={`Remove ${job.title}`}
                    disabled={remove.isPending && remove.variables?.includes(job.id)}
                    onClick={() => { remove.mutate([job.id]); if (selected.has(job.id)) toggle(job.id); }}>
                    <Icon name="trash" />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

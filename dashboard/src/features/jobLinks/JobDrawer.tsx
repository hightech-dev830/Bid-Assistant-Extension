import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useJobLink, useUpdateBid } from '../../api/queries';
import type { JobEvent } from '../../api/types';
import { Drawer } from '../../components/Drawer';
import { Icon } from '../../components/Icon';
import { ErrorBox, Spinner, Tag } from '../../components/ui';
import { dateTime, label, salaryText, timeAgo } from '../../lib/format';
import { BidStatusSelect } from './BidStatusSelect';
import { JOB_STATUS_LABEL, JOB_TYPE_LABEL, WORK_MODE_LABEL } from './constants';
import { ProfileActivityList, useJobActions } from './profileActivity';

function eventText(e: JobEvent): string {
  if (e.event === 'updated') {
    const changed = Object.keys((e.detail.changed as Record<string, unknown>) ?? {});
    const parts = changed.map(label);
    if (e.detail.description_changed) parts.push('description');
    return `Updated: ${parts.join(', ') || 'details'}`;
  }
  if (e.event === 'closed') return `Closed (${String(e.detail.reason ?? 'left the board')})`;
  if (e.event === 'expired') return `Expired (${String(e.detail.reason ?? "dropped out of the job board's feed")})`;
  if (e.event === 'reopened') return `Reopened (was ${String(e.detail.was ?? 'closed')})`;
  if (e.event === 'new') return e.detail.source ? `First found on ${String(e.detail.source)}` : 'First found';
  return label(e.event);
}

/** onRemove removes the job (the page shows any error) and should close the drawer. */
export function JobDrawer({ id, onClose, onRemove }: { id: number | null; onClose: () => void; onRemove: (id: number) => void }) {
  const { data: job, error, isLoading } = useJobLink(id);
  const update = useUpdateBid();
  const actions = useJobActions();
  const [notes, setNotes] = useState('');

  useEffect(() => setNotes(job?.bid.notes ?? ''), [job?.id, job?.bid.notes]);

  const notesChanged = job && notes !== job.bid.notes;

  return (
    <Drawer open={id !== null} onClose={onClose} label="Job details">
      {isLoading && <Spinner />}
      {error && <ErrorBox error={error} />}
      {job && (
        <div className="detail">
          <header className="detail-head">
            <span className="eyebrow">{job.company} · {job.source_label}</span>
            <h2>{job.title}</h2>
            <div className="row gap-sm wrap">
              <Tag tone={job.status === 'open' ? 'green' : job.status === 'expired' ? 'amber' : 'red'}>
                {job.status === 'open' ? 'Open' : `${JOB_STATUS_LABEL[job.status] ?? job.status} ${timeAgo(job.closed_at)}`}
              </Tag>
              <Tag>{WORK_MODE_LABEL[job.work_mode] ?? job.work_mode}</Tag>
              <Tag>{JOB_TYPE_LABEL[job.job_type] ?? job.job_type}</Tag>
              {job.salary && <Tag tone="violet">{salaryText(job.salary)}</Tag>}
            </div>
            <div className="row gap-sm wrap">
              <a className="btn sm" href={job.url} target="_blank" rel="noreferrer" onClick={(e) => actions.onOpen(e, job)}>
                <Icon name="external" /> Open job page
              </a>
              {job.source_url && job.source_url !== job.url && (
                <a className="btn line sm" href={job.source_url} target="_blank" rel="noreferrer">{job.source_label} page</a>
              )}
              <button className="btn danger sm" onClick={() => onRemove(job.id)}>
                <Icon name="trash" size={16} /> Remove
              </button>
            </div>
          </header>

          <section className="card bid-card">
            <div className="row between">
              <h3>Bid</h3>
              <span className="muted small">
                {job.bid.changed_at ? `${job.bid.source === 'extension' ? 'Set by the extension' : 'Changed'} ${timeAgo(job.bid.changed_at)}` : 'No bid yet'}
              </span>
            </div>
            <label className="field">
              <span>Status</span>
              <BidStatusSelect value={job.bid.status} disabled={update.isPending}
                onChange={(status) => update.mutate({ id: job.id, status, profile_id: actions.profileId || null })} />
            </label>
            <label className="field">
              <span>Notes</span>
              <textarea rows={3} value={notes} placeholder="Contact, follow-up date, anything to remember…" onChange={(e) => setNotes(e.target.value)} />
            </label>
            <div className="row gap-sm">
              <button className="btn sm" disabled={!notesChanged || update.isPending} onClick={() => update.mutate({ id: job.id, notes })}>
                {update.isPending ? 'Saving…' : 'Save notes'}
              </button>
              {update.isSuccess && !notesChanged && <span className="ok small"><Icon name="check" size={16} /> Saved</span>}
              {update.error && <span className="danger-text small">{update.error.message}</span>}
            </div>
            {job.application && (
              <div className="linked">
                <Icon name="plug" size={16} />
                <span>
                  <Link to={`/applications?open=${job.application.id}`}>Extension application #{job.application.id}</Link>: <strong>{label(job.application.status)}</strong>
                  {job.application.profile_name && ` · profile ${job.application.profile_name}`}
                  {job.application.resume_name && ` · ${job.application.resume_name}`}
                </span>
              </div>
            )}
          </section>

          <section className="card bid-card">
            <div className="row between">
              <h3>Profiles</h3>
              {actions.profile && (
                <button className={`btn sm${actions.isApplied(job) ? ' line' : ''}`} onClick={() => actions.toggleApplied(job)}
                  disabled={actions.byExtension(job) || actions.applying.isPending} title={actions.appliedTitle(job)}>
                  <Icon name="check" size={16} />
                  {actions.byExtension(job) ? `Applied with ${actions.profile.name}` : actions.isApplied(job) ? 'Undo applied' : `Mark applied with ${actions.profile.name}`}
                </button>
              )}
            </div>
            {actions.warning(job) && <div className="notice warn small"><Icon name="alert" size={16} /> {actions.warning(job)}</div>}
            <ProfileActivityList job={job} skip={actions.warning(job) ? actions.profileId : undefined} />
            {!actions.profile && <p className="muted small">Choose a profile on the page to mark this job applied with it.</p>}
            {actions.applying.error && <span className="danger-text small">{actions.applying.error.message}</span>}
          </section>

          <dl className="facts">
            <dt>Source</dt><dd>{job.source_label}{job.board !== 'feed' && <span className="muted"> · {job.board}</span>}</dd>
            <dt>Location</dt><dd>{job.location || '—'}</dd>
            <dt>Department</dt><dd>{job.department || '—'}</dd>
            {job.office && <><dt>Office</dt><dd>{job.office}</dd></>}
            <dt>Posted</dt><dd>{dateTime(job.first_published)}</dd>
            <dt>Found</dt><dd>{dateTime(job.first_seen_at)}</dd>
            <dt>Last seen</dt><dd>{dateTime(job.last_seen_at)}</dd>
            {job.salary_text && <><dt>Pay</dt><dd>{job.salary_text}</dd></>}
            {job.keywords.length > 0 && (
              <><dt>Keywords</dt><dd className="row gap-xs wrap">{job.keywords.map((k) => <Tag key={k}>{k}</Tag>)}</dd></>
            )}
          </dl>

          {job.events.length > 0 && (
            <section>
              <h3>History</h3>
              <ol className="timeline">
                {job.events.map((e, i) => (
                  <li key={i} className={`ev-${e.event}`}>
                    <span>{eventText(e)}</span>
                    <time className="muted small" dateTime={e.created_at ?? undefined}>{dateTime(e.created_at)}</time>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <section>
            <h3>Description</h3>
            <div className="description">{job.description || 'No description saved.'}</div>
          </section>
        </div>
      )}
    </Drawer>
  );
}

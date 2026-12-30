import { useEffect, useState } from 'react';
import { APP_STATUSES, EXTERNAL, type AppStatus, type TrackedApplication, type TrackedApplicationDetail } from '../../api/tracker';
import { useApplication, useRemoveApplication, useUpdateApplication } from '../../api/trackerQueries';
import { Drawer } from '../../components/Drawer';
import { Icon } from '../../components/Icon';
import { ErrorBox, Spinner, Tag } from '../../components/ui';
import { dateTime, label, timeAgo } from '../../lib/format';
import { FILE_LABEL, GROUP_CLASS, GROUP_LABEL, STATUS_LABEL } from './constants';
import { openFile, openFolder } from './files';
import { ScreenshotPreview } from './Screenshot';

function eventText(e: TrackedApplicationDetail['events'][number]): string {
  const d = e.detail;
  if (e.type === 'status' && d.added_by_hand) return `Added by hand as ${STATUS_LABEL[d.to as AppStatus] ?? d.to}`;
  if (e.type === 'status') return `Status: ${STATUS_LABEL[d.from as AppStatus] ?? d.from} → ${STATUS_LABEL[d.to as AppStatus] ?? d.to}`;
  if (e.type === 'autofill') return `Form filled: ${Number(d.filled ?? 0)} of ${Number(d.total ?? 0)} fields`;
  if (e.type === 'generated') return `Resume made${d.template ? ` (${String(d.template)} template)` : ''}`;
  if (e.type === 'stopped') return `Stopped${d.stage ? ` at ${String(d.stage)}` : ''}`;
  return label(e.type);
}

export function StatusSelect({ value, group, onChange, disabled, compact }: {
  value: AppStatus; group: TrackedApplicationDetail['group']; onChange: (s: AppStatus) => void; disabled?: boolean; compact?: boolean;
}) {
  return (
    <select className={`bid-select ${GROUP_CLASS[group]}${compact ? ' compact' : ''}`} value={value} disabled={disabled}
      aria-label="Application status" onClick={(e) => e.stopPropagation()} onChange={(e) => onChange(e.target.value as AppStatus)}>
      {APP_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
    </select>
  );
}

export function ApplicationDrawer({ id, onClose, onViewScreenshot, onEdit }: {
  id: number | null; onClose: () => void; onViewScreenshot: (app: TrackedApplication) => void; onEdit: (app: TrackedApplicationDetail) => void;
}) {
  const { data: app, error, isLoading } = useApplication(id);
  const update = useUpdateApplication();
  const remove = useRemoveApplication();
  const external = app?.mode === EXTERNAL;
  const removeApp = () => {
    if (app && window.confirm(`Remove the application to ${app.job.company} (${app.job.title}) for ${app.profile_name}?`)) {
      remove.mutate(app.id, { onSuccess: onClose });
    }
  };
  const [notes, setNotes] = useState('');
  useEffect(() => setNotes(app?.notes ?? ''), [app?.id, app?.notes]);
  const notesChanged = app && notes !== app.notes;
  const docs = app?.files.filter((k) => k in FILE_LABEL) ?? [];

  return (
    <Drawer open={id !== null} onClose={onClose} label="Application details">
      {isLoading && <Spinner />}
      {error && <ErrorBox error={error} />}
      {app && (
        <div className="detail">
          <header className="detail-head">
            <span className="eyebrow">{app.job.company} · {app.profile_name}</span>
            <h2>{app.job.title}</h2>
            <div className="row gap-sm wrap">
              <span className={`badge ${GROUP_CLASS[app.group]}`}>{GROUP_LABEL[app.group]}</span>
              {external && <Tag>Added by hand</Tag>}
              {app.job.source && <Tag>{app.job.platform}</Tag>}
              {app.sent_at && <Tag>Sent {dateTime(app.sent_at)}</Tag>}
              {app.follow_up ? <Tag tone="amber">Follow up: {app.waiting_days} days, no answer</Tag>
                : app.waiting_days !== null && <Tag>Waiting {app.waiting_days} day{app.waiting_days === 1 ? '' : 's'}</Tag>}
              {app.job.location && <Tag>{app.job.location}</Tag>}
              {app.job.salary && <Tag tone="violet">{app.job.salary}</Tag>}
            </div>
            <div className="row gap-sm wrap">
              {app.job.url && <a className="btn sm" href={app.job.url} target="_blank" rel="noreferrer"><Icon name="external" /> Open job page</a>}
              {app.has_screenshot && <button className="btn line sm" onClick={() => onViewScreenshot(app)}><Icon name="image" size={16} /> Screenshot</button>}
              <button className="btn line sm" onClick={() => onEdit(app)}><Icon name="edit" size={16} /> Edit details</button>
              {external && (
                <button className="btn danger sm" disabled={remove.isPending} onClick={removeApp}><Icon name="trash" size={16} /> Remove</button>
              )}
            </div>
            {remove.error && <span className="danger-text small">{remove.error.message}</span>}
          </header>

          {(!external || app.has_screenshot) && (
            <section>
              <h3>Job page when you applied</h3>
              <ScreenshotPreview app={app} onExpand={() => onViewScreenshot(app)} />
            </section>
          )}

          <section className="card bid-card">
            <div className="row between">
              <h3>Status</h3>
              <span className="muted small">Created {timeAgo(app.created_at)} · last change {timeAgo(app.last_activity_at)}</span>
            </div>
            <StatusSelect value={app.status} group={app.group} disabled={update.isPending}
              onChange={(status) => update.mutate({ id: app.id, status })} />
            <label className="field">
              <span>Notes</span>
              <textarea rows={3} value={notes} placeholder="Recruiter, interview date, follow-up sent…" onChange={(e) => setNotes(e.target.value)} />
            </label>
            <div className="row gap-sm">
              <button className="btn sm" disabled={!notesChanged || update.isPending} onClick={() => update.mutate({ id: app.id, notes })}>
                {update.isPending ? 'Saving…' : 'Save notes'}
              </button>
              {update.isSuccess && !notesChanged && <span className="ok small"><Icon name="check" size={16} /> Saved</span>}
              {update.error && <span className="danger-text small">{update.error.message}</span>}
            </div>
          </section>

          <section>
            <h3>What you sent</h3>
            {docs.length === 0 ? <p className="muted small">{external ? 'Sent without the extension: no resume files here.' : 'No resume files were made.'}</p> : (
              <div className="file-list">
                {docs.map((k) => (
                  <button key={k} className="file-btn" onClick={() => openFile(app.id, k)} title={app.file_names[k]}>
                    <Icon name={k.endsWith('_pdf') ? 'file' : 'download'} size={16} />
                    <span>{FILE_LABEL[k]}</span>
                  </button>
                ))}
                {app.output_dir && (
                  <button className="file-btn" onClick={() => openFolder(app.id)} title={app.output_dir}>
                    <Icon name="folder" size={16} />
                    <span>Open folder</span>
                  </button>
                )}
              </div>
            )}
            <dl className="facts">
              <dt>Profile</dt><dd>{app.profile_name}</dd>
              <dt>Template</dt><dd>{app.resume_template || '—'}</dd>
              <dt>Autofill</dt><dd>{app.autofill_total ? `${app.autofill_filled} of ${app.autofill_total} fields` : '—'}</dd>
              {app.output_dir && <><dt>Folder</dt><dd className="small mono break">{app.output_dir}</dd></>}
            </dl>
          </section>

          {app.events.length > 0 && (
            <section>
              <h3>History</h3>
              <ol className="timeline">
                {app.events.map((e, i) => (
                  <li key={i}><span>{eventText(e)}</span><time className="muted small">{dateTime(e.created_at)}</time></li>
                ))}
              </ol>
            </section>
          )}

          {app.cover_letter && (
            <details>
              <summary><h3 className="inline">Cover letter</h3></summary>
              <div className="description">{app.cover_letter}</div>
            </details>
          )}
          <details open={!app.has_screenshot}>
            <summary><h3 className="inline">Job description</h3></summary>
            <div className="description">{app.description || 'No description saved.'}</div>
          </details>
        </div>
      )}
    </Drawer>
  );
}

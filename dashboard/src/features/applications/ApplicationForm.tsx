import { useState } from 'react';
import { ApiError } from '../../api/client';
import { useJobLinksMeta } from '../../api/queries';
import { MANUAL_STATUSES, type NewApplication, type TrackedApplicationDetail } from '../../api/tracker';
import { useAddApplication, useEditDetails, useSources } from '../../api/trackerQueries';
import { Drawer } from '../../components/Drawer';
import { STATUS_LABEL } from './constants';

/** Common places to apply that are not job boards the extension knows. */
const MORE_SOURCES = ['LinkedIn', 'Indeed', 'Company website', 'Referral', 'Recruiter', 'Email', 'Wellfound', 'Dice', 'ZipRecruiter'];

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const toDateInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** A date input's day at noon on the browser's clock, so the day stays the same in any time zone shown. */
const fromDateInput = (day: string) => (day ? new Date(`${day}T12:00:00`).toISOString() : '');

type Form = Omit<NewApplication, 'force' | 'applied_at'> & { day: string };

function initial(app: TrackedApplicationDetail | null, profileId: number): Form {
  return {
    profile_id: app?.profile_id ?? profileId, status: 'applied', notes: '',
    title: app?.job.title ?? '', company: app?.job.company ?? '', url: app?.job.url ?? '', source: app?.job.source ?? '',
    location: app?.job.location ?? '', salary: app?.job.salary ?? '', description: app?.description ?? '',
    day: app ? toDateInput(app.sent_at) : today(),
  };
}

/** Add an application sent without the extension, or (with app) correct an application's job details and date. */
export function ApplicationForm({ open, app, defaultProfileId, onClose, onSaved }: {
  open: boolean; app: TrackedApplicationDetail | null; defaultProfileId: number; onClose: () => void; onSaved: (id: number) => void;
}) {
  const profiles = useJobLinksMeta().data?.profiles ?? [];
  const known = useSources().data?.sources ?? [];
  const add = useAddApplication();
  const edit = useEditDetails();
  const [form, setForm] = useState<Form>(() => initial(app, defaultProfileId));
  const [opened, setOpened] = useState<string | null>(null);
  const key = open ? `${app?.id ?? 'new'}` : null;
  if (key !== opened) { // (re)opened: start from the application, or empty
    setOpened(key);
    if (open) {
      setForm(initial(app, defaultProfileId || profiles[0]?.id || 0));
      add.reset();
      edit.reset();
    }
  }
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const busy = add.isPending || edit.isPending;
  const error = add.error ?? edit.error;
  const valid = form.title.trim() && form.company.trim() && (app || form.profile_id);
  const urlBad = form.url.trim() && !/^https?:\/\//i.test(form.url.trim());

  const save = () => {
    const details = {
      title: form.title, company: form.company, url: form.url, source: form.source, location: form.location,
      salary: form.salary, description: form.description, applied_at: fromDateInput(form.day),
    };
    if (app) {
      edit.mutate({ id: app.id, change: details }, { onSuccess: (a) => onSaved(a.id) });
      return;
    }
    const body: NewApplication = { ...details, profile_id: form.profile_id, status: form.status, notes: form.notes };
    add.mutate(body, {
      onSuccess: (a) => onSaved(a.id),
      onError: (e) => {
        // One application per company and profile: ask before adding a second.
        if (e instanceof ApiError && e.status === 409 && window.confirm(`${e.message}\n\nAdd this application anyway?`)) {
          add.mutate({ ...body, force: true }, { onSuccess: (a) => onSaved(a.id) });
        }
      },
    });
  };
  const sources = [...new Set([...known, ...MORE_SOURCES])];

  return (
    <Drawer open={open} onClose={onClose} label={app ? 'Edit application details' : 'Add an application'}>
      <form className="detail" onSubmit={(e) => { e.preventDefault(); if (valid && !urlBad) save(); }}>
        <header className="detail-head">
          <h2>{app ? 'Edit details' : 'Add an application'}</h2>
          <p className="muted small">
            {app ? 'Correct the job and the date it was sent. Status and notes are changed on the application itself.'
              : 'For an application you sent without the extension. It counts in the lists, the interview rate and the job links like any other.'}
          </p>
        </header>
        {!app && (
          <div className="form-grid">
            <label className="field"><span>Profile</span>
              <select value={form.profile_id || ''} onChange={(e) => set('profile_id', Number(e.target.value))} required>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="field"><span>Status</span>
              <select value={form.status} onChange={(e) => set('status', e.target.value as Form['status'])}>
                {MANUAL_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select>
            </label>
          </div>
        )}
        <div className="form-grid">
          <label className="field"><span>Company</span>
            <input value={form.company} onChange={(e) => set('company', e.target.value)} required placeholder="Acme Inc." />
          </label>
          <label className="field"><span>Job title</span>
            <input value={form.title} onChange={(e) => set('title', e.target.value)} required placeholder="Senior Software Engineer" />
          </label>
          <label className="field wide"><span>Job link <span className="muted">(optional)</span></span>
            <input type="url" value={form.url} onChange={(e) => set('url', e.target.value)} placeholder="https://" />
            {urlBad && <span className="danger-text small">Start the link with https://</span>}
          </label>
          <label className="field"><span>Applied on</span>
            <input type="date" value={form.day} max={today()} onChange={(e) => set('day', e.target.value)} />
          </label>
          <label className="field"><span>Where <span className="muted">(platform or source)</span></span>
            <input list="app-sources" value={form.source} onChange={(e) => set('source', e.target.value)} placeholder="LinkedIn, Greenhouse, referral…" />
            <datalist id="app-sources">{sources.map((s) => <option key={s} value={s} />)}</datalist>
          </label>
          <label className="field"><span>Location</span>
            <input value={form.location} onChange={(e) => set('location', e.target.value)} placeholder="Remote, United States" />
          </label>
          <label className="field"><span>Salary</span>
            <input value={form.salary} onChange={(e) => set('salary', e.target.value)} placeholder="$150k–$180k" />
          </label>
        </div>
        {!app && (
          <label className="field"><span>Notes</span>
            <textarea rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Recruiter, referral, interview date…" />
          </label>
        )}
        <label className="field"><span>Job description <span className="muted">(optional)</span></span>
          <textarea rows={6} value={form.description} onChange={(e) => set('description', e.target.value)} />
        </label>
        <div className="row gap-sm wrap">
          <button className="btn" type="submit" disabled={!valid || !!urlBad || busy}>
            {busy ? 'Saving…' : app ? 'Save details' : 'Add application'}
          </button>
          <button className="btn line" type="button" onClick={onClose}>Cancel</button>
          {error && !(error instanceof ApiError && error.status === 409) && <span className="danger-text small">{error.message}</span>}
        </div>
      </form>
    </Drawer>
  );
}

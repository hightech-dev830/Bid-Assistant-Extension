import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { saveBlob } from '../api/client';
import { useJobLinksMeta } from '../api/queries';
import { APP_GROUPS, EXTERNAL, trackerApi, type ApplicationsQuery, type TrackedApplication, type TrackedApplicationDetail } from '../api/tracker';
import { useApplications, useUpdateApplication } from '../api/trackerQueries';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Pagination, Spinner, Tag } from '../components/ui';
import { ApplicationDrawer, StatusSelect } from '../features/applications/ApplicationDrawer';
import { ApplicationForm } from '../features/applications/ApplicationForm';
import { APP_SORTS, FILE_LABEL, GROUP_LABEL } from '../features/applications/constants';
import { openFile, openFolder } from '../features/applications/files';
import { ScreenshotThumb, ScreenshotViewer } from '../features/applications/Screenshot';
import { DAYS_OPTIONS } from '../features/jobLinks/constants';
import { shortDate, timeAgo } from '../lib/format';

const PAGE_SIZE = 25;
const KEYS = ['q', 'profile', 'group', 'days', 'follow_up', 'screenshot', 'sort'] as const;

/** Applications made with the extension or added by hand: what was sent, with which profile, the job page as it was, and answers. */
export function ApplicationsPage() {
  const [params, setParams] = useSearchParams();
  const get = useCallback((k: string) => params.get(k) ?? '', [params]);
  const set = useCallback((changes: Record<string, string>) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    if (!('page' in changes)) next.delete('page');
    return next;
  }, { replace: true }), [setParams]);

  const query: ApplicationsQuery = useMemo(() => ({
    q: get('q'), profile_id: Number(get('profile')) || undefined, group: get('group'), days: Number(get('days')) || undefined,
    follow_up: get('follow_up') === '1', screenshot: get('screenshot') === '1', sort: get('sort') || 'newest',
    page: Math.max(1, Number(get('page')) || 1), page_size: PAGE_SIZE,
  }), [get]);

  const { data, error, isLoading, isPlaceholderData } = useApplications(query);
  const profiles = useJobLinksMeta().data?.profiles ?? [];
  const update = useUpdateApplication();
  const [openId, setOpenId] = useState<number | null>(Number(get('open')) || null);
  const [viewer, setViewer] = useState<{ items: TrackedApplication[]; index: number } | null>(null);
  const [search, setSearch] = useState(get('q'));
  const [exporting, setExporting] = useState(false);
  // The add form (null app) or the edit form for an application's details; closed when undefined.
  const [form, setForm] = useState<{ app: TrackedApplicationDetail | null } | undefined>();

  useEffect(() => {
    const id = setTimeout(() => search !== get('q') && set({ q: search.trim() ? search : '' }), 300);
    return () => clearTimeout(id);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = data?.items ?? [];
  const viewById = (id: number) => { const i = items.findIndex((a) => a.id === id); if (i >= 0) setViewer({ items, index: i }); };
  const active = KEYS.filter((k) => k !== 'sort' && k !== 'q' && params.has(k)).length;
  const counts = data?.counts;
  const all = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;

  const exportCsv = async () => {
    setExporting(true);
    try {
      saveBlob(await trackerApi.exportCsv(query), `applications-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Applications</h1>
          <p className="muted">
            {data ? `${data.total.toLocaleString()} application${data.total === 1 ? '' : 's'}` : 'Loading…'} made with the extension or added by hand.
            Click a picture to see the job page as it was; click a row for the resume sent, notes and history.
          </p>
        </div>
        <div className="row gap-sm">
          <button className="btn line" onClick={exportCsv} disabled={exporting || !data?.total}>
            <Icon name="download" /> {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <button className="btn" onClick={() => setForm({ app: null })}>
            <Icon name="plus" /> Add application
          </button>
        </div>
      </header>

      <div className="filters">
        <label className="search">
          <Icon name="search" />
          <input type="search" placeholder="Search title, company, notes, link…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <select aria-label="Profile" value={get('profile')} onChange={(e) => set({ profile: e.target.value })}>
          <option value="">All profiles</option>
          {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="Created" value={get('days')} onChange={(e) => set({ days: e.target.value })}>
          {DAYS_OPTIONS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
        </select>
        <label className="check" title={`Sent ${data?.follow_up_days ?? 7} or more days ago with no answer`}>
          <input type="checkbox" checked={get('follow_up') === '1'} onChange={(e) => set({ follow_up: e.target.checked ? '1' : '' })} />
          Needs follow-up
        </label>
        <label className="check">
          <input type="checkbox" checked={get('screenshot') === '1'} onChange={(e) => set({ screenshot: e.target.checked ? '1' : '' })} />
          With screenshot
        </label>
        <select aria-label="Sort" value={get('sort') || 'newest'} onChange={(e) => set({ sort: e.target.value === 'newest' ? '' : e.target.value })}>
          {APP_SORTS.map((s) => <option key={s.value} value={s.value}>Sort: {s.label}</option>)}
        </select>
        {(active > 0 || get('q')) && (
          <button className="btn soft sm" onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }); }}>
            <Icon name="x" /> Clear filters
          </button>
        )}
      </div>

      <div className="tabs" role="tablist" aria-label="Application status">
        {[{ value: '', label: 'All', n: all }, ...APP_GROUPS.map((g) => ({ value: g, label: GROUP_LABEL[g], n: counts?.[g] ?? 0 }))].map((t) => (
          <button key={t.value} role="tab" aria-selected={get('group') === t.value} className={get('group') === t.value ? 'active' : ''}
            onClick={() => set({ group: t.value })}>
            {t.label} {counts && <span className="tab-count">{t.n.toLocaleString()}</span>}
          </button>
        ))}
      </div>

      {isLoading ? <Spinner /> : error ? <ErrorBox error={error} /> : (
        <section className={`card flush${isPlaceholderData ? ' stale' : ''}`}>
          {items.length === 0 ? (
            <Empty icon="send" title="No applications match">Applications appear here when the extension makes a resume for a job, or when you add one sent another way.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table jobs apps">
                <thead>
                  <tr>
                    <th className="col-thumb">Job page</th><th>Job</th><th>Profile</th><th>Status</th><th>Sent</th><th>Resume sent</th><th className="col-actions">Open</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((a) => (
                    <tr key={a.id} className={a.follow_up ? 'already' : ''} onClick={() => setOpenId(a.id)}>
                      <td className="col-thumb"><ScreenshotThumb app={a} onOpen={() => viewById(a.id)} /></td>
                      <td className="col-job">
                        <button className="job-title" onClick={(e) => { e.stopPropagation(); setOpenId(a.id); }}>{a.job.title}</button>
                        <div className="job-sub">
                          <strong>{a.job.company}</strong>
                          {a.job.location && <span>· {a.job.location}</span>}
                          {a.job.source && <span className="muted">· {a.job.platform}</span>}
                          {a.mode === EXTERNAL && <Tag>Added by hand</Tag>}
                          {a.notes && <span className="note-dot" title={a.notes}>· note</span>}
                        </div>
                      </td>
                      <td className="nowrap">{a.profile_name}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <StatusSelect compact value={a.status} group={a.group} disabled={update.isPending && update.variables?.id === a.id}
                          onChange={(status) => update.mutate({ id: a.id, status })} />
                      </td>
                      <td className="nowrap">
                        {a.sent_at ? (
                          <div className="stack">
                            <span title={a.sent_at}>{shortDate(a.sent_at)}</span>
                            {a.follow_up ? <Tag tone="amber"><Icon name="clock" size={13} /> {a.waiting_days}d, follow up</Tag>
                              : a.waiting_days !== null && <span className="muted small">waiting {a.waiting_days}d</span>}
                          </div>
                        ) : <span className="muted small">not sent · {timeAgo(a.created_at)}</span>}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="row gap-xs wrap">
                          {a.files.filter((k) => k.endsWith('_pdf')).map((k) => (
                            <button key={k} className="file-chip" onClick={() => openFile(a.id, k)} title={`Open the ${FILE_LABEL[k]}`}>
                              {k === 'resume_pdf' ? 'Resume' : 'Cover'}
                            </button>
                          ))}
                          {!a.files.some((k) => k.endsWith('_pdf')) && <span className="muted">—</span>}
                        </div>
                      </td>
                      <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                        {a.files.length > 0 && (
                          <button className="icon-btn" onClick={() => openFolder(a.id)} title="Open the resume folder" aria-label={`Open the resume folder for ${a.job.title}`}>
                            <Icon name="folder" />
                          </button>
                        )}
                        {a.job.url && (
                          <a className="icon-btn" href={a.job.url} target="_blank" rel="noreferrer" title="Open job page" aria-label={`Open ${a.job.title}`}>
                            <Icon name="external" />
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data && <Pagination page={data.page} pageSize={data.page_size} total={data.total}
            onPage={(p) => { set({ page: String(p) }); window.scrollTo({ top: 0 }); }} />}
        </section>
      )}

      <ApplicationForm open={form !== undefined} app={form?.app ?? null} defaultProfileId={Number(get('profile')) || 0}
        onClose={() => setForm(undefined)} onSaved={(id) => { setForm(undefined); setOpenId(id); }} />
      <ApplicationDrawer id={form ? null : openId} onClose={() => setOpenId(null)} onEdit={(app) => setForm({ app })} onViewScreenshot={(app) => {
        const i = items.findIndex((a) => a.id === app.id);
        setViewer(i >= 0 ? { items, index: i } : { items: [app], index: 0 });
      }} />
      {viewer && viewer.items[viewer.index] && (
        <ScreenshotViewer items={viewer.items} index={viewer.index} onIndex={(index) => setViewer({ ...viewer, index })} onClose={() => setViewer(null)}
          onDetails={(id) => { setViewer(null); setOpenId(id); }} />
      )}
    </div>
  );
}

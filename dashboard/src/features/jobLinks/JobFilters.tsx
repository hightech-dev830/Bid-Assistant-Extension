import { useEffect, useState } from 'react';
import { ACTIVITIES, BID_STATUSES } from '../../api/types';
import { useJobLinksMeta } from '../../api/queries';
import { Icon } from '../../components/Icon';
import { ACTIVITY_LABEL, BID_LABEL, DAYS_OPTIONS, JOB_TYPE_LABEL, SORT_OPTIONS, WORK_MODE_LABEL } from './constants';
import { useJobFilters } from './useJobFilters';
import { firstName, useProfileChoice } from './useProfileChoice';

/** The profile you are bidding with, and the filters about what it did: opened or applied links,
 * and companies it already applied to (each company once per profile). */
export function ProfileBar() {
  const { get, set } = useJobFilters();
  const { profileId, profile, profiles, setProfileId } = useProfileChoice();
  const who = profile ? firstName(profile.name) : null;
  return (
    <div className="profile-bar">
      <label className="profile-pick">
        <span>Profile</span>
        <select value={profileId} onChange={(e) => setProfileId(Number(e.target.value))}>
          <option value={0}>All profiles</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>{p.name} · {p.applied_companies} compan{p.applied_companies === 1 ? 'y' : 'ies'} applied</option>
          ))}
        </select>
      </label>
      <select aria-label="Link activity" value={get('activity')} onChange={(e) => set({ activity: e.target.value })}>
        <option value="">Any link</option>
        {ACTIVITIES.map((a) => <option key={a} value={a}>{ACTIVITY_LABEL[a]}{who ? ` by ${who}` : ' by any profile'}</option>)}
      </select>
      <label className="check">
        <input type="checkbox" checked={get('hide_applied') === '1'} onChange={(e) => set({ hide_applied: e.target.checked ? '1' : '' })} />
        Hide companies {who ? `${who} applied to` : 'any profile applied to'}
      </label>
      <span className="muted small grow">
        {profile ? `Links you open and jobs you mark applied are saved for ${profile.name}.` : 'Choose a profile to save the links you open and the jobs you apply for.'}
      </span>
    </div>
  );
}

export function BidTabs() {
  const { get, set } = useJobFilters();
  const current = get('bid_status');
  const tabs = [{ value: '', label: 'All' }, ...BID_STATUSES.map((s) => ({ value: s, label: BID_LABEL[s] }))];
  return (
    <div className="tabs" role="tablist" aria-label="Bid status">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={current === t.value} className={current === t.value ? 'active' : ''}
          onClick={() => set({ bid_status: t.value })}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function JobFilters() {
  const { get, set, clear, active } = useJobFilters();
  const meta = useJobLinksMeta().data;
  const [search, setSearch] = useState(get('q'));

  // Search as you type, a moment after the last key.
  useEffect(() => {
    const id = setTimeout(() => search !== get('q') && set({ q: search.trim() ? search : '' }), 300);
    return () => clearTimeout(id);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setSearch(get('q')), [get]);

  return (
    <div className="filters">
      <label className="search">
        <Icon name="search" />
        <input type="search" placeholder="Search title, company, location, notes…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </label>
      <select aria-label="Job status" value={get('status') || 'open'} onChange={(e) => set({ status: e.target.value === 'open' ? '' : e.target.value })}>
        <option value="open">Open jobs</option>
        <option value="closed,expired">Closed or expired</option>
        <option value="all">All jobs</option>
      </select>
      <select aria-label="Work mode" value={get('work_mode')} onChange={(e) => set({ work_mode: e.target.value })}>
        <option value="">Any work mode</option>
        {(meta?.work_modes ?? Object.keys(WORK_MODE_LABEL)).map((m) => <option key={m} value={m}>{WORK_MODE_LABEL[m] ?? m}</option>)}
      </select>
      <select aria-label="Job type" value={get('job_type')} onChange={(e) => set({ job_type: e.target.value })}>
        <option value="">Any job type</option>
        {(meta?.job_types ?? Object.keys(JOB_TYPE_LABEL)).map((t) => <option key={t} value={t}>{JOB_TYPE_LABEL[t] ?? t}</option>)}
      </select>
      <select aria-label="Source" value={get('source')} onChange={(e) => set({ source: e.target.value })}>
        <option value="">All sources</option>
        {meta?.sources.filter((s) => s.count > 0).map((s) => <option key={s.source} value={s.source}>{s.label} ({s.count})</option>)}
      </select>
      <select aria-label="Company" value={get('company')} onChange={(e) => set({ company: e.target.value })}>
        <option value="">All companies</option>
        {meta?.companies.map((c) => <option key={c.key} value={c.key}>{c.company} ({c.count})</option>)}
      </select>
      <select aria-label="Keyword" value={get('keyword')} onChange={(e) => set({ keyword: e.target.value })}>
        <option value="">Any keyword</option>
        {meta?.keywords.map((k) => <option key={k.keyword} value={k.keyword}>{k.keyword} ({k.count})</option>)}
      </select>
      <select aria-label="Found" value={get('days')} onChange={(e) => set({ days: e.target.value })}>
        {DAYS_OPTIONS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
      </select>
      <label className="check">
        <input type="checkbox" checked={get('salary') === '1'} onChange={(e) => set({ salary: e.target.checked ? '1' : '' })} />
        With salary
      </label>
      <select aria-label="Sort" value={get('sort') || 'newest'} onChange={(e) => set({ sort: e.target.value === 'newest' ? '' : e.target.value })}>
        {SORT_OPTIONS.map((s) => <option key={s.value} value={s.value}>Sort: {s.label}</option>)}
      </select>
      {(active > 0 || get('q')) && (
        <button className="btn soft sm" onClick={() => { setSearch(''); clear(); }}>
          <Icon name="x" /> Clear filters
        </button>
      )}
    </div>
  );
}

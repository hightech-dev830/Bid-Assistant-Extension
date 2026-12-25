import { useEffect, useState } from 'react';
import { useBulkBid, useJobLinks, useRemoveJobs } from '../api/queries';
import type { BidStatus } from '../api/types';
import { Icon } from '../components/Icon';
import { Empty, ErrorBox, Pagination, Spinner } from '../components/ui';
import { BidStatusSelect } from '../features/jobLinks/BidStatusSelect';
import { JobDrawer } from '../features/jobLinks/JobDrawer';
import { BidTabs, JobFilters, ProfileBar } from '../features/jobLinks/JobFilters';
import { JobTable } from '../features/jobLinks/JobTable';
import { useJobFilters } from '../features/jobLinks/useJobFilters';
import { useProfileChoice } from '../features/jobLinks/useProfileChoice';
import { NotFetchedYet } from './OverviewPage';

export function JobLinksPage() {
  const { query, set } = useJobFilters();
  const { data, error, isLoading, isPlaceholderData } = useJobLinks(query);
  const bulk = useBulkBid();
  const { profile } = useProfileChoice();
  const remove = useRemoveJobs();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkStatus, setBulkStatus] = useState<BidStatus>('applied');
  const [openId, setOpenId] = useState<number | null>(null);

  // A new filter or page starts a new selection.
  const queryKey = JSON.stringify(query);
  useEffect(() => setSelected(new Set()), [queryKey]);

  const applyBulk = () =>
    bulk.mutate({ ids: [...selected], status: bulkStatus, profile_id: profile?.id ?? null }, { onSuccess: () => setSelected(new Set()) });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Job links</h1>
          <p className="muted">
            {data ? `${data.total.toLocaleString()} job${data.total === 1 ? '' : 's'}` : 'Loading…'} · fetched from company job sites (Greenhouse, Lever, Ashby, …) and remote job boards. Click a job for details and notes; the check marks it applied with the chosen profile; the bin removes a job link for good.
          </p>
        </div>
      </header>

      <ProfileBar />
      <JobFilters />
      <BidTabs />

      {selected.size > 0 && (
        <div className="bulk-bar">
          <strong>{selected.size} selected</strong>
          <span className="muted">Set bid status to</span>
          <BidStatusSelect compact value={bulkStatus} onChange={setBulkStatus} label="Bid status for the selected jobs" />
          {profile && ['applied', 'interview', 'offer'].includes(bulkStatus) && <span className="muted small">and mark applied with {profile.name}</span>}
          <button className="btn sm" onClick={applyBulk} disabled={bulk.isPending}>{bulk.isPending ? 'Saving…' : 'Apply'}</button>
          <button className="btn danger sm" disabled={remove.isPending}
            onClick={() => { remove.mutate([...selected]); setSelected(new Set()); }}>
            <Icon name="trash" size={16} /> Remove
          </button>
          <button className="btn line sm" onClick={() => setSelected(new Set())}>Clear selection</button>
          {bulk.error && <span className="danger-text small">{bulk.error.message}</span>}
        </div>
      )}

      {remove.error && <div className="notice danger-text small">Could not remove: {remove.error.message}</div>}

      {isLoading ? <Spinner /> : error ? <ErrorBox error={error} /> : !data?.fetcher_ready ? <NotFetchedYet /> : (
        <section className={`card flush${isPlaceholderData ? ' stale' : ''}`}>
          {data.items.length === 0 ? (
            <Empty title="No jobs match these filters">Try another bid status or clear the filters.</Empty>
          ) : (
            <JobTable items={data.items} selected={selected} onSelect={setSelected} onOpen={setOpenId} />
          )}
          <Pagination page={data.page} pageSize={data.page_size} total={data.total}
            onPage={(p) => { set({ page: String(p) }); window.scrollTo({ top: 0 }); }} />
        </section>
      )}

      <JobDrawer id={openId} onClose={() => setOpenId(null)} onRemove={(id) => { setOpenId(null); remove.mutate([id]); }} />
    </div>
  );
}

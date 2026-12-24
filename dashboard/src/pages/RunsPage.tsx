import { useState } from 'react';
import { useFetchRuns } from '../api/queries';
import { ErrorBox, Pagination, Spinner } from '../components/ui';
import { NotFetchedYet, RunsTable } from './OverviewPage';

export function RunsPage() {
  const [page, setPage] = useState(1);
  const { data, error, isLoading } = useFetchRuns(page);
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Fetch runs</h1>
          <p className="muted">Each run of job-link-fetching/job_fetcher.py. Replaced: saved jobs pushed out by newer ones. Expired: dropped out of a job board's feed.</p>
        </div>
      </header>
      {isLoading ? <Spinner /> : error ? <ErrorBox error={error} /> : !data?.fetcher_ready ? <NotFetchedYet /> : (
        <section className="card flush">
          <RunsTable runs={data.items} />
          <Pagination page={page} pageSize={data.page_size} total={data.total} onPage={setPage} />
        </section>
      )}
    </div>
  );
}

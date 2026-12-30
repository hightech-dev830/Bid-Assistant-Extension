import { Link } from 'react-router-dom';
import { useJobLinksMeta, useJobLinksStats } from '../api/queries';
import { BID_STATUSES, type FetchRun, type SourceRunCounts } from '../api/types';
import { Empty, ErrorBox, Spinner } from '../components/ui';
import { ApplicationsOverview } from '../features/applications/ApplicationsOverview';
import { InterviewInsights } from '../features/applications/InterviewInsights';
import { BarList, DailyBars } from '../features/overview/charts';
import { BID_LABEL, WORK_MODE_LABEL } from '../features/jobLinks/constants';
import { duration, num, timeAgo } from '../lib/format';

function Stat({ label, value, to, hint }: { label: string; value: number; to?: string; hint?: string }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{num(value)}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </>
  );
  return to ? <Link className="stat" to={to}>{body}</Link> : <div className="stat">{body}</div>;
}

export function NotFetchedYet() {
  return (
    <Empty icon="refresh" title="No fetched jobs yet">
      Run <code>job-link-fetching\run.bat --once</code> to fetch the companies in job-link-fetching\companies and the remote job boards.
    </Empty>
  );
}

export function OverviewPage() {
  const { data, error, isLoading } = useJobLinksStats();
  const keywords = useJobLinksMeta().data?.keywords ?? [];
  if (isLoading) return <Spinner />;
  if (error) return <ErrorBox error={error} />;
  if (!data?.fetcher_ready) return <NotFetchedYet />;
  const { jobs, bids, runs } = data;
  const last = runs[0];
  const active = bids.bidding + bids.applied + bids.interview + bids.offer;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="muted">
            {last ? <>Last fetch {timeAgo(last.finished_at ?? last.started_at)} · {num(last.new)} new, {num(last.closed + last.expired)} closed or expired</> : 'No fetch run yet'}
          </p>
        </div>
        <Link className="btn" to="/jobs?bid_status=new">Review unbid jobs</Link>
      </header>

      <h2 className="section-title">Applications</h2>
      <ApplicationsOverview />

      <InterviewInsights />

      <h2 className="section-title">Job links</h2>
      <div className="stats">
        <Stat label="Open jobs" value={jobs.open} to="/jobs" hint={`${num(jobs.companies)} companies · ${num(jobs.with_salary)} with salary`} />
        <Stat label="New in 24 hours" value={jobs.new_24h} to="/jobs?days=1" hint={`${num(jobs.new_7d)} this week`} />
        <Stat label="Not bid yet" value={jobs.open_not_bid} to="/jobs?bid_status=new" hint="Open jobs" />
        <Stat label="Active bids" value={active} to="/jobs?status=all&sort=bid_updated" hint="Bidding to offer" />
        <Stat label="Interviews" value={bids.interview} to="/jobs?bid_status=interview&status=all" />
        <Stat label="Offers" value={bids.offer} to="/jobs?bid_status=offer&status=all" />
      </div>

      <div className="grid-2">
        <section className="card">
          <h2>Bid pipeline</h2>
          <p className="muted small">Fetched jobs you have acted on, open and closed. {num(bids.new)} not bid yet.</p>
          <BarList rows={BID_STATUSES.filter((s) => s !== 'new').map((s) => ({ label: BID_LABEL[s], value: bids[s], to: `/jobs?bid_status=${s}&status=all` }))} />
        </section>
        <section className="card">
          <h2>New jobs per day</h2>
          <p className="muted small">Jobs first found by the fetcher, last 14 days.</p>
          <DailyBars data={data.daily} />
        </section>
        <section className="card">
          <h2>Open jobs by work mode</h2>
          <BarList rows={Object.entries(data.work_modes).map(([m, v]) => ({ label: WORK_MODE_LABEL[m] ?? m, value: v, to: `/jobs?work_mode=${m}` }))} />
        </section>
        <section className="card">
          <h2>Open jobs by source</h2>
          <p className="muted small">Where the job links came from: company job sites, then job boards.</p>
          <BarList rows={data.sources.map((s) => ({ label: s.label, value: s.count, to: `/jobs?source=${s.source}` }))} />
        </section>
        <section className="card">
          <h2>Jobs by keyword</h2>
          <p className="muted small">Keywords from keywords.txt found in the titles; top 8.</p>
          <BarList rows={keywords.slice(0, 8).map((k) => ({ label: k.keyword, value: k.count, to: `/jobs?keyword=${encodeURIComponent(k.keyword)}&status=all` }))} />
        </section>
      </div>

      <section className="card">
        <div className="row between">
          <h2>Recent fetch runs</h2>
          <Link to="/runs" className="small">All runs</Link>
        </div>
        <RunsTable runs={runs} />
      </section>
    </div>
  );
}

/** Hover text of a run's count: the count per source. */
function sourceTitle(run: FetchRun, key: keyof SourceRunCounts): string {
  return Object.entries(run.per_source)
    .filter(([, counts]) => counts[key])
    .map(([source, counts]) => `${source}: ${num(counts[key])}`)
    .join('\n');
}

export function RunsTable({ runs }: { runs: FetchRun[] }) {
  if (!runs.length) return <p className="muted">No runs yet.</p>;
  return (
    <div className="table-wrap">
      <table className="table runs">
        <thead>
          <tr>
            <th>Run</th><th>Started</th><th>Took</th><th className="num">Lists read</th><th className="num">Listed</th>
            <th className="num">Matched</th><th className="num">Kept</th><th className="num">Companies</th><th className="num">New</th>
            <th className="num">Updated</th><th className="num">Closed</th><th className="num">Expired</th><th className="num">Reopened</th>
            <th className="num">Replaced</th><th>Errors</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => {
            const errors = Object.entries(r.errors);
            return (
              <tr key={r.id}>
                <td className="mono">#{r.id}</td>
                <td className="nowrap" title={r.started_at ?? ''}>{timeAgo(r.started_at)}</td>
                <td className="nowrap">{r.finished_at ? duration(r.started_at, r.finished_at) : <span className="muted">running</span>}</td>
                <td className="num">{r.lists ? num(r.lists) : <span className="muted">—</span>}{r.lists_failed > 0 && <span className="danger-text"> ({r.lists_failed} failed)</span>}</td>
                <td className="num" title={sourceTitle(r, 'listed')}>{num(r.jobs_listed)}</td>
                <td className="num" title={sourceTitle(r, 'matched')}>{num(r.jobs_matched)}</td>
                <td className="num" title={sourceTitle(r, 'kept')}>{num(r.jobs_kept)}</td>
                <td className="num">{num(r.companies)}</td>
                <td className="num" title={sourceTitle(r, 'new')}>{num(r.new)}</td>
                <td className="num">{num(r.updated)}</td>
                <td className="num">{num(r.closed)}</td>
                <td className="num">{num(r.expired)}</td>
                <td className="num">{num(r.reopened)}</td>
                <td className="num">{num(r.replaced)}</td>
                <td>
                  {errors.length === 0 ? <span className="muted">—</span> : (
                    <details>
                      <summary className="danger-text">{errors.length} error{errors.length > 1 ? 's' : ''}</summary>
                      <ul className="errors">{errors.map(([list, msg]) => <li key={list}><strong>{list}</strong>: {msg}</li>)}</ul>
                    </details>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

# Job link fetching

`job_fetcher.py` collects job links into the Bid Assistant database (the connection in
`backend/config.json`). Start it with `run.bat` (add `--once` for a single run). It runs
again after the interval set under **Settings → Job fetching** on the dashboard.

## Rules

- Only jobs whose **title** contains a word from `keywords.txt` are kept.
- Only **US jobs** are kept (`parsing.is_us_location`): the location names the US, a US state,
  a US city or a state code ("Remote - US", "Austin, TX"), or names no place at all ("Remote",
  "Anywhere"). A location that names only another country, region or a town not known to be in
  the US is skipped, and saved jobs like that are deleted on the next run (not those with a bid).
  `--any-country` turns this off for a run.
- A job removed on the web dashboard (bin button) is never saved again (table `job_link_removed`).
- Remote, hybrid and onsite jobs are all kept; `work_mode` says which.
- At most **5 jobs per company** (Settings → *Jobs kept per company*), the newest first.
  When a company posts a newer matching job, the oldest saved one is replaced.
- A company counts once across all sources ("Stripe, Inc." on one site = "stripe" on another).
- The same job on two sources (same company, same title) is saved once. The company's own
  job site wins over a job board.

## Sources (`source` column)

| source | type | what it reads |
|---|---|---|
| `greenhouse` | company job site | companies in `companies/greenhouse.txt` |
| `lever` | company job site | `companies/lever.txt` |
| `ashby` | company job site | `companies/ashby.txt` (includes salaries) |
| `workable` | company job site | `companies/workable.txt` |
| `recruitee` | company job site | `companies/recruitee.txt` |
| `smartrecruiters` | company job site | `companies/smartrecruiters.txt` |
| `remoteok` | job board | Remote OK feed, latest ~100 remote jobs |
| `remotive` | job board | Remotive feed; read at most every 6 h (it asks for at most 4 calls a day) |
| `himalayas` | job board | Himalayas feed, newest 200; read every 6 h |
| `jobicy` | job board | Jobicy feed, latest 100 remote jobs |
| `arbeitnow` | job board | Arbeitnow feed (mostly Europe; remote and onsite) |
| `weworkremotely` | job board | We Work Remotely RSS feed |
| `workingnomads` | job board | Working Nomads feed |

Remotive, Himalayas, Arbeitnow, We Work Remotely and SmartRecruiters block some networks
(HTTP 403 or a refused connection). Job fetching has its own proxy, apart from the AI proxy:
**Settings → Job fetching → Proxy for job fetching** (`host:port`,
`http://user:pass@host:port` or `socks5://host:port`), used

- **for all job sites**: every request goes through the proxy. A site the proxy cannot reach
  is read directly for the rest of the run, and if the proxy does not answer at all, the
  whole run goes direct;
- **only for sites that block this network**: requests go direct, and a site that answers
  403 or refuses the connection is read through the proxy for the rest of the run;
- **off**.

For one run, `--proxy host:port` (or `--proxy off`) with `--proxy-mode all|blocked` overrides
the setting.

The job boards ask to be credited: link back to the job's page on the board (`source_url`)
wherever you show their jobs.

## Tables

`fetched_jobs`, one row per job:

- `source`: where the job link came from (table above). `board`: the company's token on
  that site, or `feed` for a job board. `job_id`: the job's id there.
- `url`: the job page to open and apply on. `source_url`: the posting on the source.
- `company`, `company_key` (the same company across sources), `title`, `location`,
  `department`, `office`.
- `work_mode`: remote / hybrid / onsite. `job_type`: full_time / part_time / contract /
  internship / temporary. `*_source` says how it was decided: `source` (the site says so),
  `field`, `location`, `title`, `description`, or `default` (a guess: a posting tied to a city
  that never mentions remote work is onsite; one that names no type is full-time).
- `salary_min`, `salary_max`, `salary_currency`, `salary_period`, `salary_text`.
- `description` (plain text) and `description_html`, `keywords` (the keywords found in the title).
- `status`: `open`; `closed` (the company took it off its job site); `expired` (it dropped
  out of a job board's feed, which only shows recent jobs, so it may still be open).

`fetched_job_events`: `new`, `updated` (old and new values), `closed`, `expired`, `reopened`.
`job_fetch_runs`: one row per run, with counts per source and the lists that failed.

The web dashboard (`backend/app/routers/job_links.py`) reads these tables, shows each job's
source, and filters by source. Bids are saved by the backend in `job_link_bids`, keyed by
`(source, job_id)`. A job with a bid (any status but "new", set on the dashboard or by applying
with the extension) is never replaced or deleted by the fetcher: it is kept outside the
per-company limit until it closes.

The first version (Greenhouse only) used `greenhouse_jobs` and `greenhouse_job_events`; the
fetcher renamed them to the tables above, keeping their rows. The old `greenhouse_fetch_runs`
table is no longer written.

## Adding companies

Add a line `token  # Company Name` to the site's file in `companies/`. Delete a line to stop
fetching a company; its saved jobs (except those with a bid) are deleted at the next run. Edits apply at the next run.

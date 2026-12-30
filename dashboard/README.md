# Bid Assistant web dashboard

React + Vite + TypeScript app to manage the job links fetched by `job-link-fetching/` and their bid status.
It talks to the backend's API (`backend/`), which reads the same PostgreSQL database.

Sign in with a backend user (the same account as the extension).

## Run

The backend must be running (`backend\run.bat`, port 8765). Restart it after updating, so it has the new
`/api/job-links` routes and creates the `job_link_bids` table.

- **Everyday use:** run `build.bat` once (and after each change), then open http://127.0.0.1:8765/dashboard/
  (the backend serves `dist/`).
- **Development:** `run-dev.bat` (or `npm run dev`), then open http://localhost:5173/dashboard/.
  Changes reload at once; `/api` is forwarded to the backend (`BACKEND_URL` in `.env.local` changes where).

## Pages

- **Overview**: applications sent today and this week, follow-ups due, sent per day, and per profile
  (sent, companies, interviews, response rate); then open / new / unbid job counts, bid pipeline, new jobs per day, work modes, keywords, recent fetch runs.
- **Job links**: search and filter (job status, work mode, job type, company, keyword, date found, salary),
  bid-status tabs, inline and bulk bid-status changes, a detail panel with notes, history and the description.
  Filters are kept in the address bar, so a view can be bookmarked.
- **Applications**: every application made with the extension, with a thumbnail of the job page as it was
  when the resume was made (click it for the full page; arrow keys go to the next one). Filter by profile,
  status (in progress / applied / interview / offer / rejected), date, *needs follow-up* (sent 7+ days ago with
  no answer) and *with screenshot*; change the status inline; export the list as CSV. A row opens the resume and
  cover letter sent (PDF opens, Word downloads), notes, history, cover letter and job description.
  A filled form counts as sent: the extension cannot see the form being submitted.
- **Fetch runs**: every run of the fetcher with its counts and errors.

## Bid status

`Not bid → Bidding → Applied → Interview → Offer`, or `Rejected` / `Skipped`. Stored in the `job_link_bids` table,
keyed by the Greenhouse job id, so it survives the fetcher saving the job again.

- An extension application to a Greenhouse job (its link has the job id) sets the status automatically:
  started, generated or filled is *Bidding*; applied, interview, offer and rejected carry over.
  Whichever changed last wins: a status set here after the application's last change is kept.
- The fetcher keeps every job with a status other than *Not bid*, even when newer jobs would replace it
  or its company is taken out of companies.txt; it is only marked closed when it leaves the board.

## Profiles: opened and applied links

Choose a profile at the top of Job links (kept in this browser). Then:

- Opening a job link records it as opened for that profile; the check button marks it applied (and sets a
  *Not bid* or *Bidding* status to *Applied*). Setting an applied status with a profile chosen marks it too.
- Link filter: not opened yet / opened / opened, not applied / applied / not applied, by that profile
  (by any profile when none is chosen). **Hide companies … applied to** leaves out every job of a company the
  profile already applied to, so a company gets one application per profile.
- The Profiles column shows each profile's state: *applied* (this job), *same company* (applied there for
  another job), *opened*. Opening or marking a job of a company the profile already applied to asks first.
- Applied counts the extension's applications too: status filled, applied, interview, offer or rejected,
  matched to the company by name. Marks made here are stored in `job_link_marks`.

## Profiles and questions

**Profiles** edits each profile the extension applies with: personal info and links (used on resumes and
forms), the initial resume, the resume template (or a random one per application) and the DeepSeek and Claude
prompts. Text changes wait for **Save**; the resume and template save at once. Profiles can be created,
exported and imported as JSON, and deleted while they have no applications.

**Questions** shows every form question with one answer column per profile (or one profile with the profile
filter). Choices save on click and typed answers when you leave the field. A profile without the question can
get it with **Add for …**; the copy button gives the other profiles that answer where they have none. Questions
can be added to chosen profiles, renamed or retyped for every profile, or deleted (autofill then asks again).
The backend routes are in `backend/app/routers/admin.py` (`/api/admin/...`); profile edits use the extension's
own `/api/profiles` routes.

## Interview rate and applications added by hand

**Overview → Interview rate** (filters: period by date sent, profile): interview rate, answer rate, offers,
rejections, median days to interview and applications with no answer yet; the path from sent to offer; time to
interview; the rate by week sent; and the rate by profile, platform, way of applying (Auto apply, filled by you,
added by hand), seniority in the job title and resume template, with the list of interviews. An application
counts as interviewed when its status reached Interview or Offer, even if it was rejected later; set the status
when the invitation comes, so the days to interview are right. Rows with fewer than 10 applications are faded.

**Applications → Add application** records one sent without the extension (mode `external`): profile, status,
company, title, link, platform, date, location, salary, notes, description. A second application of a profile to
the same company asks first. **Edit details** (any application) corrects the job and the sent date; applications
added by hand can be removed. Backend: `routers/tracker.py` and `routers/interviews.py`.

## Generate resume

**Generate resume** makes a resume and cover letter for any job without opening an application: choose the
profile and template, enter the job title (and company, optional) and paste the description. It runs the same two
AI steps and templates as the extension (when step 1 is set to the DeepSeek web chat, which only the extension
can drive, the step 2 model writes the first draft too) and takes a minute or a few. The page shows each step,
then a PDF preview of both documents with **.docx** downloads; the files are also saved in
`<save folder>/<profile>/<date>_<company>_<title>`. Earlier ones stay listed under *Generated*; **Edit and redo**
puts a job back in the form. Backend: `backend/app/routers/generator.py` (`/api/generator/...`, table `generated_docs`).

## Layout

```
src/
  api/          client.ts (fetch + token), jobLinks.ts (endpoints), queries.ts (React Query hooks), types.ts
  auth/         AuthContext (login, logout on 401), RequireAuth (route guard)
  components/   Layout, Drawer, Icon, shared UI (badges, pagination, empty and error states)
  features/     jobLinks/ (filters, table, detail panel), overview/ (charts)
  pages/        one file per route
  lib/          formatting
  styles/       global.css (tokens shared with the extension)
```

To add a page: an API function in `api/`, a hook in `api/queries.ts`, a page in `pages/`, a route in `App.tsx`
and a link in `components/Layout.tsx`. Backend routes for the dashboard are in `backend/app/routers/job_links.py`.

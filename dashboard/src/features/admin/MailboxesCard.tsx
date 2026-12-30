import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { mailApi, type CalendarEvent, type MailAppSettings, type MailMessage, type Mailbox } from '../../api/admin';
import { useMailAction, useMailApps, useProfileMailboxes } from '../../api/adminQueries';
import { Icon } from '../../components/Icon';
import { ErrorBox, Tag } from '../../components/ui';
import { timeAgo } from '../../lib/format';

const PROVIDER = { gmail: 'Gmail', outlook: 'Outlook' } as const;

/** Opens Google's or Microsoft's sign-in in a popup; `done` runs once it reports back or is closed. */
function oauthPopup(url: string, done: () => void) {
  const win = window.open(url, 'bidMailOAuth', 'width=520,height=700');
  if (!win) throw new Error('The browser blocked the sign-in window. Allow popups for this page and press Connect again.');
  let finished = false;
  const end = () => {
    if (finished) return;
    finished = true;
    window.clearInterval(timer);
    window.removeEventListener('message', onMessage);
    done();
  };
  const onMessage = (e: MessageEvent) => {
    if (e.data?.type === 'bid-mailbox') window.setTimeout(end, 300);
  };
  window.addEventListener('message', onMessage);
  const timer = window.setInterval(() => win.closed && end(), 800);
}

/** A profile's mailboxes: Gmail and/or Outlook connected by signing in with OAuth. Auto apply reads them for the
 *  codes and verification links sites email; recent mail and calendar events can be looked at here. */
export function MailboxesCard({ profileId, profileName }: { profileId: number; profileName?: string }) {
  const { data: boxes = [], error, refetch } = useProfileMailboxes(profileId);
  const apps = useMailApps();
  const [waiting, setWaiting] = useState<'' | Mailbox['provider']>('');
  const [setup, setSetup] = useState<'' | Mailbox['provider']>('');
  const connect = useMailAction(async (provider: Mailbox['provider']) => {
    const { url } = await mailApi.connect(profileId, provider);
    setWaiting(provider);
    oauthPopup(url, () => {
      setWaiting('');
      void refetch();
    });
  });
  const start = (provider: Mailbox['provider']) => {
    setSetup('');
    if (apps.data && !apps.data[provider]) setSetup(provider);
    else connect.mutate(provider);
  };

  return (
    <section className="card">
      <div className="row between wrap">
        <div>
          <h3>Mailboxes</h3>
          <p className="muted small">
            This person's Gmail or Outlook, connected by signing in to Google or Microsoft. Auto apply reads it for the codes and verification links
            sites email during an application. Read only: nothing is sent, moved or deleted. Connect only accounts whose owner agreed.
          </p>
        </div>
        <div className="row gap-sm">
          <button className="btn soft sm" onClick={() => start('gmail')} disabled={connect.isPending || waiting !== ''}><Icon name="plus" size={16} /> Connect Gmail</button>
          <button className="btn soft sm" onClick={() => start('outlook')} disabled={connect.isPending || waiting !== ''}><Icon name="plus" size={16} /> Connect Outlook</button>
        </div>
      </div>
      {error && <ErrorBox error={error} />}
      {connect.error && <ErrorBox error={connect.error} />}
      {waiting && (
        <div className="notice small">
          Sign in with {profileName ? `${profileName}'s` : "this person's"} {PROVIDER[waiting]} account in the window that opened and allow access. This updates by itself.
        </div>
      )}
      {setup && apps.data && <AppSetup provider={setup} redirectUri={apps.data.redirect_uri} onDone={() => { setSetup(''); void apps.refetch(); }} />}
      {!boxes.length && !waiting && !setup && <p className="muted small">No mailbox yet. Press Connect Gmail or Connect Outlook.</p>}
      <div className="mailboxes">
        {boxes.map((mb) => <MailboxRow key={mb.id} mb={mb} onChanged={() => void refetch()} />)}
      </div>
    </section>
  );
}

function statusTag(mb: Mailbox) {
  if (!mb.enabled) return <Tag>Off</Tag>;
  return mb.status === 'connected' ? <Tag tone="green">Connected</Tag> : mb.status === 'error' ? <Tag tone="red">Needs attention</Tag> : <Tag tone="amber">Not checked</Tag>;
}

const when = (iso: string, allDay = false) =>
  allDay ? new Date(iso).toLocaleDateString() : new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function MailboxRow({ mb, onChanged }: { mb: Mailbox; onChanged: () => void }) {
  const [view, setView] = useState<'' | 'mail' | 'events'>('');
  const check = useMailAction(() => mailApi.check(mb.id));
  const toggle = useMailAction((enabled: boolean) => mailApi.update(mb.id, { enabled }));
  const disconnect = useMailAction(() => mailApi.disconnect(mb.id));
  const reconnect = useMailAction(async () => oauthPopup((await mailApi.reconnect(mb.id)).url, onChanged));
  const failure = check.error ?? toggle.error ?? disconnect.error ?? reconnect.error;
  const name = mb.address || PROVIDER[mb.provider];

  const del = () =>
    window.confirm(`Disconnect ${name}? Bid Assistant loses access to this mailbox${mb.provider === 'gmail' ? ' and Google is told to drop it' : ''}.`) &&
    disconnect.mutate(undefined);

  return (
    <div className="mailbox">
      <div className="row between wrap gap-sm">
        <div className="row gap-sm wrap">
          <Icon name="mail" />
          <strong>{name}</strong>
          <Tag>{PROVIDER[mb.provider]}</Tag>
          {statusTag(mb)}
        </div>
        <div className="row gap-sm wrap">
          <label className="check small" title="Auto apply reads this mailbox for codes and links">
            <input type="checkbox" checked={mb.enabled} disabled={toggle.isPending} onChange={(e) => toggle.mutate(e.target.checked)} /> Use
          </label>
          <button className={`btn ${view === 'mail' ? 'soft' : 'line'} sm`} onClick={() => setView(view === 'mail' ? '' : 'mail')}>Recent mail</button>
          {mb.calendar && <button className={`btn ${view === 'events' ? 'soft' : 'line'} sm`} onClick={() => setView(view === 'events' ? '' : 'events')}><Icon name="clock" size={16} /> Calendar</button>}
          <button className="btn line sm" onClick={() => check.mutate(undefined)} disabled={check.isPending} title="Sign in now and see that it works">
            <Icon name="refresh" size={16} /> {check.isPending ? 'Checking…' : 'Check'}
          </button>
          {mb.status === 'error' && <button className="btn soft sm" onClick={() => reconnect.mutate(undefined)} disabled={reconnect.isPending}>Reconnect</button>}
          <button className="btn danger sm" onClick={del} disabled={disconnect.isPending}><Icon name="plug" size={16} /> Disconnect</button>
        </div>
      </div>
      <p className="muted small">
        Checked {timeAgo(mb.last_checked_at)}{mb.last_code_at && ` · last code ${timeAgo(mb.last_code_at)}`}
      </p>
      {mb.status === 'error' && mb.last_error && <div className="notice small">{mb.last_error}</div>}
      {failure && <ErrorBox error={failure} />}
      {view === 'mail' && <RecentMail id={mb.id} />}
      {view === 'events' && <Events id={mb.id} />}
    </div>
  );
}

function RecentMail({ id }: { id: number }) {
  const { data, error, isLoading } = useQuery({ queryKey: ['mail', 'messages', id], queryFn: () => mailApi.messages(id, 15), retry: false });
  if (isLoading) return <p className="muted small">Loading…</p>;
  if (error) return <ErrorBox error={error} />;
  const list: MailMessage[] = data?.messages ?? [];
  if (!list.length) return <p className="muted small">No mail.</p>;
  return (
    <ul className="mail-list">
      {list.map((m) => (
        <li key={m.id} className={m.unread ? 'unread' : ''}>
          <span className="who" title={m.from}>{m.from_name || m.from}</span>
          <span className="what"><b>{m.subject || '(no subject)'}</b> <span className="muted">{m.preview}</span></span>
          <time>{when(m.received_at)}</time>
        </li>
      ))}
    </ul>
  );
}

function Events({ id }: { id: number }) {
  const { data, error, isLoading } = useQuery({ queryKey: ['mail', 'events', id], queryFn: () => mailApi.events(id, 14), retry: false });
  if (isLoading) return <p className="muted small">Loading…</p>;
  if (error) return <ErrorBox error={error} />;
  const list: CalendarEvent[] = data?.events ?? [];
  if (!list.length) return <p className="muted small">Nothing in the next 14 days.</p>;
  return (
    <ul className="mail-list">
      {list.map((e) => (
        <li key={e.id}>
          <time>{when(e.start, e.all_day)}</time>
          <span className="what"><b>{e.title}</b>{e.location && <span className="muted"> {e.location}</span>}</span>
          {/^https?:\/\//i.test(e.link) && <a href={e.link} target="_blank" rel="noreferrer"><Icon name="external" size={14} /> Open</a>}
        </li>
      ))}
    </ul>
  );
}

/** The OAuth app for a provider, made once for every profile (saved in Settings). */
function AppSetup({ provider, redirectUri, onDone }: { provider: Mailbox['provider']; redirectUri: string; onDone: () => void }) {
  const [values, setValues] = useState<Partial<MailAppSettings>>({});
  const save = useMailAction(() => mailApi.saveAppSettings(values));
  const set = (key: keyof MailAppSettings) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [key]: e.target.value.trim() }));
  const copy = () => navigator.clipboard?.writeText(redirectUri);
  const ready = provider === 'gmail' ? values.google_client_id && values.google_client_secret : values.ms_client_id;

  return (
    <div className="mailbox new">
      <h4>Set up the {provider === 'gmail' ? 'Google' : 'Microsoft'} app (once, for every profile)</h4>
      <p className="muted small row gap-sm wrap">
        Redirect URI to register: <code>{redirectUri}</code>
        <button className="btn line sm" onClick={copy}><Icon name="copy" size={16} /> Copy</button>
      </p>
      {provider === 'gmail' ? (
        <ol className="muted small steps">
          <li>In <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a>, create a project "Bid Assistant".</li>
          <li>Enable the <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a> and the <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noreferrer">Google Calendar API</a>.</li>
          <li>In <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>, get started with audience <b>External</b>; under Data access add <code>gmail.readonly</code> and <code>calendar.readonly</code>.</li>
          <li>Under Audience press <b>Publish app</b>: in Testing, Google ends sign-ins after 7 days. On sign-in Google warns the app is unverified: Advanced → Go to Bid Assistant.</li>
          <li>Under Clients create a <b>Web application</b> client with the redirect URI above, and paste its ID and secret here.</li>
        </ol>
      ) : (
        <ol className="muted small steps">
          <li>In <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noreferrer">Microsoft Entra → App registrations</a>, press New registration.</li>
          <li>Name "Bid Assistant", <b>any organizational directory and personal Microsoft accounts</b>, Redirect URI type <b>Public client/native (mobile &amp; desktop)</b> with the URI above.</li>
          <li>Under Authentication → Settings turn on <b>Allow public client flows</b> and save.</li>
          <li>Under API permissions add Microsoft Graph → Delegated → <b>Mail.Read</b> and <b>Calendars.Read</b>.</li>
          <li>Paste the Application (client) ID here. No secret is needed.</li>
        </ol>
      )}
      <div className="form-grid">
        {provider === 'gmail' ? (
          <>
            <label className="field"><span>Google client ID</span><input onChange={set('google_client_id')} placeholder="…apps.googleusercontent.com" autoComplete="off" /></label>
            <label className="field"><span>Google client secret</span><input type="password" onChange={set('google_client_secret')} autoComplete="new-password" /></label>
          </>
        ) : (
          <label className="field"><span>Microsoft application (client) ID</span><input onChange={set('ms_client_id')} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" /></label>
        )}
      </div>
      {save.error && <ErrorBox error={save.error} />}
      <div className="row gap-sm">
        <button className="btn sm" onClick={() => save.mutate(undefined, { onSuccess: onDone })} disabled={!ready || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</button>
        <button className="btn line sm" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

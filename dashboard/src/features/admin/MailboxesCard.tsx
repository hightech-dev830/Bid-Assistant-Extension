import { useEffect, useRef, useState } from 'react';
import { mailApi, type Mailbox } from '../../api/admin';
import { useMailAction, useMsClientId, useProfileMailboxes } from '../../api/adminQueries';
import { Icon } from '../../components/Icon';
import { ErrorBox, Tag } from '../../components/ui';
import { timeAgo } from '../../lib/format';

const PROVIDER = { gmail: 'Gmail', outlook: 'Outlook' } as const;

/** A profile's mailboxes: Gmail (app password) and/or Outlook (Microsoft sign-in), read to pick up the codes sites
 *  such as Greenhouse email during an application. */
export function MailboxesCard({ profileId }: { profileId: number }) {
  const { data: boxes = [], error } = useProfileMailboxes(profileId);
  const [adding, setAdding] = useState<'' | 'gmail' | 'outlook'>('');

  return (
    <section className="card">
      <div className="row between wrap">
        <div>
          <h3>Mailboxes</h3>
          <p className="muted small">
            Email accounts of this person that Auto apply reads to pick up codes sites send during an application, such as Greenhouse's
            security code. Read only: nothing is sent, moved or deleted. Connect only accounts whose owner agreed.
          </p>
        </div>
        <div className="row gap-sm">
          <button className="btn soft sm" onClick={() => setAdding('gmail')} disabled={adding !== ''}><Icon name="plus" size={16} /> Gmail</button>
          <button className="btn soft sm" onClick={() => setAdding('outlook')} disabled={adding !== ''}><Icon name="plus" size={16} /> Outlook</button>
        </div>
      </div>
      {error && <ErrorBox error={error} />}
      {!boxes.length && !adding && <p className="muted small">No mailbox yet.</p>}
      <div className="mailboxes">
        {boxes.map((mb) => <MailboxRow key={mb.id} mb={mb} />)}
      </div>
      {adding === 'gmail' && <AddGmail profileId={profileId} onDone={() => setAdding('')} />}
      {adding === 'outlook' && <AddOutlook profileId={profileId} onDone={() => setAdding('')} />}
    </section>
  );
}

function statusTag(mb: Mailbox) {
  if (!mb.enabled) return <Tag>Off</Tag>;
  if (mb.signin) return <Tag tone="amber">Waiting for sign-in</Tag>;
  return mb.status === 'connected' ? <Tag tone="green">Connected</Tag> : mb.status === 'error' ? <Tag tone="red">Needs attention</Tag> : <Tag tone="amber">Not checked</Tag>;
}

function MailboxRow({ mb }: { mb: Mailbox }) {
  const check = useMailAction(() => mailApi.check(mb.id));
  const toggle = useMailAction((enabled: boolean) => mailApi.update(mb.id, { enabled }));
  const remove = useMailAction(() => mailApi.remove(mb.id));
  const connect = useMailAction(() => mailApi.connect(mb.id));
  const password = useMailAction((app_password: string) => mailApi.update(mb.id, { app_password }));
  const failure = check.error ?? toggle.error ?? remove.error ?? connect.error ?? password.error;

  const newPassword = () => {
    const value = window.prompt(`New Gmail app password for ${mb.address}:`);
    if (value?.trim()) password.mutate(value.trim());
  };
  const del = () => window.confirm(`Remove ${mb.address || PROVIDER[mb.provider]} from this profile?`) && remove.mutate(undefined);

  return (
    <div className="mailbox">
      <div className="row between wrap gap-sm">
        <div className="row gap-sm wrap">
          <Icon name="mail" />
          <strong>{mb.address || PROVIDER[mb.provider]}</strong>
          <Tag>{PROVIDER[mb.provider]}</Tag>
          {statusTag(mb)}
        </div>
        <div className="row gap-sm wrap">
          <label className="check small">
            <input type="checkbox" checked={mb.enabled} disabled={toggle.isPending} onChange={(e) => toggle.mutate(e.target.checked)} /> Use
          </label>
          <button className="btn line sm" onClick={() => check.mutate(undefined)} disabled={check.isPending} title="Sign in now and see that it works">
            <Icon name="refresh" size={16} /> {check.isPending ? 'Checking…' : 'Check'}
          </button>
          {mb.provider === 'gmail' ? (
            <button className="btn line sm" onClick={newPassword} disabled={password.isPending}>New app password</button>
          ) : !mb.signin && (
            <button className="btn line sm" onClick={() => connect.mutate(undefined)} disabled={connect.isPending}>Sign in again</button>
          )}
          <button className="btn danger sm" onClick={del} disabled={remove.isPending} aria-label="Remove mailbox"><Icon name="trash" size={16} /></button>
        </div>
      </div>
      <p className="muted small">
        Checked {timeAgo(mb.last_checked_at)}{mb.last_code_at && ` · last code ${timeAgo(mb.last_code_at)}`}
      </p>
      {mb.status === 'error' && mb.last_error && !mb.signin && <div className="notice small">{mb.last_error}</div>}
      {mb.signin && <SignIn mb={mb} />}
      {failure && <ErrorBox error={failure} />}
    </div>
  );
}

/** Outlook sign-in in progress: show the code and ask the backend every few seconds whether it is done. */
function SignIn({ mb }: { mb: Mailbox }) {
  const poll = useMailAction(() => mailApi.poll(mb.id));
  const signin = mb.signin!;
  const latest = useRef(poll);
  latest.current = poll;
  useEffect(() => {
    const t = window.setInterval(() => !latest.current.isPending && latest.current.mutate(undefined), Math.max(5, signin.interval) * 1000);
    return () => window.clearInterval(t);
  }, [signin.interval]);
  const copy = () => navigator.clipboard?.writeText(signin.user_code);

  return (
    <div className="notice warn signin">
      <div>
        <p>
          Open <a href={signin.verification_uri} target="_blank" rel="noreferrer">{signin.verification_uri}</a>, enter this code and
          sign in with the Outlook account (the profile's owner can do this on their own device):
        </p>
        <p className="row gap-sm">
          <code className="signin-code">{signin.user_code}</code>
          <button className="btn line sm" onClick={copy}><Icon name="copy" size={16} /> Copy</button>
        </p>
        <p className="small">Waiting for the sign-in… The code works until {new Date(signin.expires_at).toLocaleTimeString()}.</p>
      </div>
    </div>
  );
}

function AddGmail({ profileId, onDone }: { profileId: number; onDone: () => void }) {
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const add = useMailAction(() => mailApi.addGmail(profileId, address.trim(), password));

  return (
    <div className="mailbox new">
      <h4>Add a Gmail account</h4>
      <p className="muted small">
        Gmail needs an <b>app password</b>, not the account password: in the Google Account, turn on 2-Step Verification, then open{' '}
        <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">myaccount.google.com/apppasswords</a>, create one
        named "Bid Assistant" and paste the 16 letters here. It is checked before it is saved.
      </p>
      <div className="form-grid">
        <label className="field"><span>Gmail address</span><input type="email" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="name@gmail.com" /></label>
        <label className="field"><span>App password</span><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="abcd efgh ijkl mnop" autoComplete="new-password" /></label>
      </div>
      {add.error && <ErrorBox error={add.error} />}
      <div className="row gap-sm">
        <button className="btn sm" onClick={() => add.mutate(undefined, { onSuccess: onDone })} disabled={add.isPending || !address.trim() || !password.trim()}>
          {add.isPending ? 'Checking…' : 'Connect Gmail'}
        </button>
        <button className="btn line sm" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function AddOutlook({ profileId, onDone }: { profileId: number; onDone: () => void }) {
  const { data: clientId = '', isLoading } = useMsClientId();
  const [draft, setDraft] = useState('');
  const saveId = useMailAction((id: string) => mailApi.setMsClientId(id));
  const add = useMailAction(() => mailApi.addOutlook(profileId));

  return (
    <div className="mailbox new">
      <h4>Add an Outlook account</h4>
      {isLoading ? null : !clientId ? (
        <>
          <p className="muted small">
            Outlook mail is read through Microsoft Graph with your own free app registration (once, for every profile):
          </p>
          <ol className="muted small steps">
            <li>Open <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noreferrer">Microsoft Entra → App registrations</a> and press <b>New registration</b>.</li>
            <li>Name it "Bid Assistant", choose <b>Accounts in any organizational directory and personal Microsoft accounts</b>, leave Redirect URI empty, Register.</li>
            <li>Under <b>Authentication</b>, set <b>Allow public client flows</b> to Yes and save.</li>
            <li>Under <b>API permissions</b>, add Microsoft Graph → Delegated → <b>Mail.Read</b> (User.Read and offline_access are there or added the same way).</li>
            <li>Copy the <b>Application (client) ID</b> from Overview and paste it here.</li>
          </ol>
          <div className="row gap-sm">
            <input aria-label="Microsoft application (client) ID" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" size={40} />
            <button className="btn sm" onClick={() => saveId.mutate(draft.trim())} disabled={!draft.trim() || saveId.isPending}>Save app ID</button>
          </div>
          {saveId.error && <ErrorBox error={saveId.error} />}
        </>
      ) : (
        <p className="muted small">
          Press Connect: you get a short code to enter at microsoft.com/devicelogin while signed in to the Outlook account. The backend then keeps the
          sign-in alive by itself; it asks again only if Microsoft ends it (a password change, or 90 days without use).
        </p>
      )}
      {add.error && <ErrorBox error={add.error} />}
      <div className="row gap-sm">
        {clientId && (
          <button className="btn sm" onClick={() => add.mutate(undefined, { onSuccess: onDone })} disabled={add.isPending}>
            {add.isPending ? 'Starting…' : 'Connect Outlook'}
          </button>
        )}
        <button className="btn line sm" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

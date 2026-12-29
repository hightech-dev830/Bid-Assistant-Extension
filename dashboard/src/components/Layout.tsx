import { NavLink, Outlet } from 'react-router-dom';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { Icon, type IconName } from './Icon';

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: 'Overview', icon: 'grid' },
  { to: '/jobs', label: 'Job links', icon: 'link' },
  { to: '/applications', label: 'Applications', icon: 'send' },
  { to: '/generate', label: 'Generate resume', icon: 'sparkle' },
  { to: '/runs', label: 'Fetch runs', icon: 'refresh' },
  { to: '/profiles', label: 'Profiles', icon: 'user' },
  { to: '/questions', label: 'Questions', icon: 'help' },
];

export function Layout() {
  const { username, logout } = useAuth();
  const qc = useQueryClient();
  const fetching = useIsFetching() > 0;
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">B</span>
          <div>
            <strong>Bid Assistant</strong>
            <span>Job links &amp; applications</span>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to === '/'}>
              <Icon name={item.icon} />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button className="btn line sm" onClick={() => qc.invalidateQueries()} disabled={fetching} title="Reload data">
            <Icon name="refresh" /> {fetching ? 'Loading…' : 'Refresh'}
          </button>
          <div className="user">
            <span className="avatar">{(username ?? '?').slice(0, 1).toUpperCase()}</span>
            <span className="user-name">{username}</span>
            <button className="icon-btn" onClick={logout} title="Log out" aria-label="Log out">
              <Icon name="logout" />
            </button>
          </div>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

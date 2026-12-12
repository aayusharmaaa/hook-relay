import { useQuery } from '@tanstack/react-query';
import { FlaskConical, Inbox, KeyRound, LayoutDashboard, LogOut, Radio, Skull, Sparkles } from 'lucide-react';
import { motion } from 'motion/react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { api, type Overview } from '../lib/api';
import { useAuth } from '../lib/auth';
import { cx } from './ui';

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-2 font-semibold tracking-tight', className)}>
      <svg viewBox="0 0 32 32" className="size-6" aria-hidden>
        <rect width="32" height="32" rx="8" fill="#171C22" />
        <circle cx="9" cy="16" r="3.5" fill="#22D3EE" />
        <circle cx="23" cy="16" r="3.5" fill="none" stroke="#22D3EE" strokeWidth="2" />
        <path
          d="M13 16h5.5m-2.5-3 3 3-3 3"
          fill="none"
          stroke="#22D3EE"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      hookrelay
    </span>
  );
}

/** The page name for the top bar, from the first path segment. */
function pageTitle(path: string): string {
  const seg = path.split('/')[1] ?? '';
  const item = nav.find((n) => n.to === `/${seg}`);
  if (path.split('/').length > 2) return seg === 'events' ? 'Event' : seg === 'endpoints' ? 'Endpoint' : (item?.label ?? '');
  return item?.label ?? 'Overview';
}

const nav = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/endpoints', label: 'Endpoints', icon: Radio },
  { to: '/events', label: 'Events', icon: Inbox },
  { to: '/dlq', label: 'Dead letters', icon: Skull, badge: true },
  { to: '/chaos', label: 'Chaos receiver', icon: FlaskConical },
  { to: '/api-keys', label: 'API keys', icon: KeyRound },
];

export function Layout() {
  const { user, signOut } = useAuth();
  const location = useLocation();
  const { data } = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.get<{ data: Overview }>('/v1/stats/overview').then((r) => r.data),
    refetchInterval: 4000,
  });
  const dead = data?.deliveries.dead ?? 0;

  return (
    <div className="flex min-h-dvh">
      {/* Heavier, solid material for the structural region. */}
      <aside className="sticky top-0 flex h-dvh w-56 shrink-0 flex-col border-r border-line bg-surface">
        <Link to="/" className="flex h-14 items-center px-4" aria-label="Overview">
          <Logo />
        </Link>
        <nav className="flex-1 space-y-0.5 px-2 py-2" aria-label="Main">
          {nav.map(({ to, label, icon: Icon, end, badge }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cx(
                  'relative flex h-8 items-center gap-2.5 rounded-lg px-2.5 transition-colors duration-150',
                  isActive ? 'text-ink' : 'text-muted hover:text-ink',
                )
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <motion.span
                      layoutId="nav-active"
                      className="absolute inset-0 rounded-lg bg-surface-2"
                      transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
                    />
                  )}
                  <Icon className={cx('relative size-4', isActive && 'text-accent')} />
                  <span className="relative">{label}</span>
                  {badge && dead > 0 && (
                    <span className="tabular relative ml-auto rounded-full bg-bad/15 px-1.5 text-[11.5px] font-medium text-bad">
                      {dead}
                    </span>
                  )}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="px-2 pb-2">
          <Link
            to="/welcome"
            className="flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-muted transition-colors duration-150 hover:bg-surface-2 hover:text-ink"
          >
            <Sparkles className="size-4" />
            Product tour
          </Link>
        </div>
        <div className="border-t border-line p-3">
          <div className="flex items-center gap-2">
            <div className="grid size-7 place-items-center rounded-full bg-accent/15 text-[12px] font-semibold text-accent">
              {user?.name.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px]">{user?.name}</p>
              <p className="truncate text-[11.5px] text-faint">{user?.email}</p>
            </div>
            <button
              onClick={signOut}
              title="Sign out"
              aria-label="Sign out"
              className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Translucent bar: the page scrolls underneath it. */}
        <header className="material-bar sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line/70 px-8">
          <p className="text-[13px] font-medium text-muted">{pageTitle(location.pathname)}</p>
          <p className="inline-flex items-center gap-2 text-[12.5px] text-muted" title="Data refreshes every few seconds">
            <span className="size-1.5 rounded-full bg-ok pulse-dot text-ok" />
            Live
          </p>
        </header>
        <motion.main
          key={location.pathname.split('/')[1]}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: 'spring', bounce: 0, duration: 0.35 }}
          className="mx-auto max-w-6xl px-8 py-8"
        >
          <Outlet />
        </motion.main>
      </div>
    </div>
  );
}

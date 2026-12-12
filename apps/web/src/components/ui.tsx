import { Check, Copy, LoaderCircle } from 'lucide-react';
import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import type { DeliveryStatus } from '../lib/api';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-bg hover:brightness-110 font-medium',
  secondary: 'bg-surface-2 text-ink border border-line hover:border-line-strong',
  ghost: 'text-muted hover:text-ink hover:bg-surface-2',
  danger: 'bg-bad/10 text-bad border border-bad/30 hover:bg-bad/20',
};

/** Feedback on press, not on release: scales down the instant the pointer goes down. */
export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  icon,
  className,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; loading?: boolean; icon?: ReactNode }) {
  return (
    <button
      {...props}
      disabled={disabled || loading}
      className={cx(
        'inline-flex select-none items-center justify-center gap-1.5 rounded-lg transition-[transform,background-color,border-color,filter] duration-100 ease-out active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50',
        size === 'sm' ? 'h-7 px-2.5 text-[13px]' : 'h-9 px-3.5',
        variants[variant],
        className,
      )}
    >
      {loading ? <LoaderCircle className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

const statusStyle: Record<string, { dot: string; text: string; label: string }> = {
  pending: { dot: 'bg-muted', text: 'text-muted', label: 'pending' },
  in_flight: { dot: 'bg-info pulse-dot text-info', text: 'text-info', label: 'in flight' },
  retrying: { dot: 'bg-warn', text: 'text-warn', label: 'retrying' },
  succeeded: { dot: 'bg-ok', text: 'text-ok', label: 'succeeded' },
  dead: { dot: 'bg-bad', text: 'text-bad', label: 'dead' },
  active: { dot: 'bg-ok', text: 'text-ok', label: 'active' },
  paused: { dot: 'bg-warn', text: 'text-warn', label: 'paused' },
  disabled: { dot: 'bg-bad', text: 'text-bad', label: 'disabled' },
  closed: { dot: 'bg-ok', text: 'text-ok', label: 'circuit closed' },
  open: { dot: 'bg-bad pulse-dot text-bad', text: 'text-bad', label: 'circuit open' },
  half_open: { dot: 'bg-warn', text: 'text-warn', label: 'probing' },
};

/** Status as a small dot and a lowercase word, never a big coloured block. */
export function StatusPill({ status, className }: { status: DeliveryStatus | string; className?: string }) {
  const s = statusStyle[status] ?? statusStyle.pending!;
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap', s.text, className)}>
      <span className={cx('size-1.5 rounded-full', s.dot)} />
      {s.label}
    </span>
  );
}

export function StatusDot({ status }: { status: DeliveryStatus }) {
  const s = statusStyle[status] ?? statusStyle.pending!;
  return <span title={s.label} className={cx('inline-block size-2 rounded-full', s.dot)} />;
}

export function Card({
  children,
  className,
  title,
  action,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className={cx('rounded-xl border border-line bg-surface', className)}>
      {title && (
        <header className="flex h-11 items-center justify-between border-b border-line px-4">
          <h2 className="text-[13px] font-medium text-muted">{title}</h2>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function CopyText({ value, display, className }: { value: string; display?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={`Copy ${value}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
      className={cx('group inline-flex items-center gap-1.5 font-mono text-[12.5px] text-muted hover:text-ink', className)}
    >
      <span className="truncate">{display ?? value}</span>
      {copied ? (
        <Check className="size-3.5 shrink-0 text-ok" />
      ) : (
        <Copy className="size-3.5 shrink-0 opacity-0 group-hover:opacity-100" />
      )}
    </button>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[22px] font-semibold leading-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      {icon && <div className="mb-3 text-faint">{icon}</div>}
      <p className="font-medium">{title}</p>
      {children && <div className="mt-2 max-w-md text-muted">{children}</div>}
    </div>
  );
}

export function Loading() {
  return (
    <div className="flex justify-center py-16 text-muted">
      <LoaderCircle className="size-5 animate-spin" />
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as { message?: string; details?: { field: string | null; message: string }[] };
  return (
    <div role="alert" className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[13px] text-bad">
      {e.message ?? 'Something went wrong'}
      {e.details && e.details.length > 0 && (
        <ul className="mt-1 list-disc pl-4">
          {e.details.map((d, i) => (
            <li key={i}>
              {d.field && <span className="font-mono">{d.field}: </span>}
              {d.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[12.5px] text-muted">{hint}</span>}
    </label>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cx(
        'h-9 w-full rounded-lg border border-line bg-bg px-3 text-ink placeholder:text-faint focus:border-accent/60 focus:outline-none',
        className,
      )}
    />
  );
}

export function Kpi({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'bad' | 'ok' | 'warn';
}) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3.5">
      <p className="text-[12.5px] text-muted">{label}</p>
      <p
        className={cx(
          'tabular mt-1 text-[26px] font-semibold tracking-tight',
          tone === 'bad' && 'text-bad',
          tone === 'ok' && 'text-ok',
          tone === 'warn' && 'text-warn',
        )}
      >
        {value}
      </p>
      {hint && <p className="mt-0.5 text-[12.5px] text-faint">{hint}</p>}
    </div>
  );
}

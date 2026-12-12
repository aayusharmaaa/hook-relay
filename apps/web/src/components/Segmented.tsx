import { motion } from 'motion/react';
import { useId } from 'react';
import { cx } from './ui';

/**
 * Segmented control. The highlight is one shared element that springs between options,
 * so the eye follows it from the old choice to the new one instead of watching a jump-cut.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = 'md',
  label,
}: {
  options: { value: T; label: string; tone?: 'ok' | 'bad' | 'warn' }[];
  value: T;
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  label: string;
}) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-0.5 rounded-lg border border-line bg-bg p-0.5">
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(o.value)}
            className={cx(
              'relative rounded-md transition-colors duration-150 active:scale-[0.97]',
              size === 'sm' ? 'h-7 px-2.5 text-[13px]' : 'h-8 px-3',
              selected ? 'text-ink' : 'text-muted hover:text-ink',
            )}
          >
            {selected && (
              <motion.span
                layoutId={`seg-${id}`}
                className="absolute inset-0 rounded-md border border-line-strong bg-surface-2"
                transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
              />
            )}
            <span className="relative inline-flex items-center gap-1.5">
              {o.tone && (
                <span
                  className={cx(
                    'size-1.5 rounded-full',
                    o.tone === 'ok' && 'bg-ok',
                    o.tone === 'bad' && 'bg-bad',
                    o.tone === 'warn' && 'bg-warn',
                  )}
                />
              )}
              {o.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

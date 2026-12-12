import { LoaderCircle, Search, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useEventTypes } from '../lib/api';
import { comboboxReducer, initialComboboxState, type ComboboxAction } from '../lib/combobox';
import { cx } from './ui';

const KEY_ACTIONS: Record<string, ComboboxAction['type']> = {
  ArrowDown: 'arrowDown',
  ArrowUp: 'arrowUp',
  Enter: 'enter',
  Escape: 'escape',
};

/**
 * Event type filter: a list-autocomplete combobox (WAI-ARIA combobox pattern) suggesting the project's
 * event types with their 24h counts. Typing narrows the list; the filter changes only when an option is
 * chosen, Enter is pressed (free text filters by exactly what was typed) or × is clicked.
 *
 * All keyboard and selection decisions live in the pure reducer in lib/combobox.ts.
 */
export function EventTypeCombobox({
  value,
  onChange,
  label = 'Filter by event type',
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-option-${i}`;
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const [state, setState] = useState(() => initialComboboxState(value));
  const send = useCallback((action: ComboboxAction) => setState((s) => comboboxReducer(s, action)), []);

  // Report committed values up, and take values set from outside, without echoing either back.
  const reported = useRef(value);
  useEffect(() => {
    if (state.value !== reported.current) {
      reported.current = state.value;
      onChange(state.value);
    }
  }, [state.value, onChange]);
  useEffect(() => {
    if (value !== reported.current) {
      reported.current = value;
      send({ type: 'sync', value });
    }
  }, [value, send]);

  // Until the user types, show every type rather than only the one already selected.
  const query = state.inputValue === state.value ? '' : state.inputValue;
  const { types, isLoading, isError } = useEventTypes(query, { enabled: state.open });
  const typesKey = types.map((t) => t.type).join('\n');
  useEffect(() => {
    send({ type: 'optionsChanged', options: typesKey ? typesKey.split('\n') : [] });
  }, [typesKey, send]);
  const countOf = new Map(types.map((t) => [t.type, t.count24h]));

  // Click outside closes. pointerdown, so it also works for touch.
  useEffect(() => {
    if (!state.open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) send({ type: 'close' });
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [state.open, send]);

  // Keep the highlighted option in view while arrowing through a long list.
  useEffect(() => {
    if (state.open && state.highlighted >= 0) {
      document.getElementById(optionId(state.highlighted))?.scrollIntoView({ block: 'nearest' });
    }
    // optionId is derived from id, which is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.open, state.highlighted]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const type = KEY_ACTIONS[e.key];
    if (!type) return;
    e.preventDefault();
    send({ type } as ComboboxAction);
  };

  let status: ReactNode = null;
  if (isError) status = "Couldn't load event types. Press Enter to filter by the text.";
  else if (isLoading && state.options.length === 0)
    status = (
      <span className="inline-flex items-center gap-2">
        <LoaderCircle className="size-3.5 animate-spin" /> Loading types…
      </span>
    );
  else if (state.options.length === 0) status = 'No matching types';

  return (
    <div ref={root} className="relative">
      <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-faint" />
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-expanded={state.open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={state.open && state.highlighted >= 0 ? optionId(state.highlighted) : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="payment.succeeded"
        value={state.inputValue}
        onChange={(e) => send({ type: 'input', text: e.target.value })}
        onFocus={() => send({ type: 'open' })}
        onClick={() => send({ type: 'open' })}
        // Tabbing away closes too. Option clicks don't blur (their mousedown is prevented).
        onBlur={() => send({ type: 'close' })}
        onKeyDown={onKeyDown}
        className={cx(
          'h-9 w-64 rounded-lg border border-line bg-bg pl-8 font-mono text-[13px] text-ink placeholder:text-faint focus:border-accent/60 focus:outline-none',
          state.value ? 'pr-8' : 'pr-3',
        )}
      />
      {state.value && (
        <button
          type="button"
          aria-label="Clear event type filter"
          onClick={() => {
            send({ type: 'clear' });
            input.current?.focus();
          }}
          className="absolute top-1.5 right-1.5 rounded-md p-1 text-muted transition-[transform,background-color] duration-100 hover:bg-surface-2 hover:text-ink active:scale-[0.92]"
        >
          <X className="size-3.5" />
        </button>
      )}

      <AnimatePresence>
        {state.open && (
          <motion.div
            key="popover"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            // Same critically damped spring as Dialog: nothing was flicked, so nothing overshoots.
            transition={{ type: 'spring', bounce: 0, duration: 0.25 }}
            // Keep focus in the input: clicking an option or the scrollbar must not blur it.
            onMouseDown={(e) => e.preventDefault()}
            className="absolute top-full left-0 z-30 mt-1.5 w-80 origin-top overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl shadow-black/50"
          >
            <ul id={listId} role="listbox" aria-label="Event types" className="max-h-72 overflow-y-auto p-1 empty:hidden">
              {state.options.map((type, i) => {
                const count = countOf.get(type) ?? 0;
                const highlighted = i === state.highlighted;
                return (
                  <li
                    key={type}
                    id={optionId(i)}
                    role="option"
                    aria-selected={highlighted}
                    onMouseMove={() => send({ type: 'highlight', index: i })}
                    onClick={() => send({ type: 'select', index: i })}
                    className={cx(
                      'relative flex h-8 cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 font-mono text-[12.5px]',
                      count === 0 ? 'text-faint' : 'text-ink',
                    )}
                  >
                    {highlighted && (
                      // One shared highlight that springs between options, as in Segmented.
                      <motion.span
                        layoutId={`${id}-highlight`}
                        className="absolute inset-0 rounded-md bg-surface-2"
                        transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
                      />
                    )}
                    <span className="relative truncate">{type}</span>
                    <span
                      title={`${count} in the last 24 hours`}
                      className={cx('tabular relative shrink-0 font-sans text-[12px]', count === 0 ? 'text-faint' : 'text-muted')}
                    >
                      {count}
                      <span className="sr-only"> events in the last 24 hours</span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <div aria-live="polite" className={cx(status ? 'px-3 py-2.5 text-[13px]' : 'sr-only', isError ? 'text-bad' : 'text-muted')}>
              {status}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

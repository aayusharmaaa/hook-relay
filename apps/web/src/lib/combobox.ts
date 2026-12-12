/**
 * Keyboard and selection logic for a list-autocomplete combobox (WAI-ARIA combobox pattern).
 * Pure: no React, no DOM. The component renders the state and forwards events as actions.
 *
 *   value       the committed selection (what the page filters by)
 *   inputValue  what is in the text box right now
 *   highlighted index into options, -1 for none (aria-activedescendant)
 */
export interface ComboboxState {
  value: string;
  inputValue: string;
  open: boolean;
  options: string[];
  highlighted: number;
}

export type ComboboxAction =
  | { type: 'input'; text: string }
  | { type: 'open' }
  | { type: 'close' }
  | { type: 'escape' }
  | { type: 'optionsChanged'; options: string[] }
  | { type: 'arrowDown' }
  | { type: 'arrowUp' }
  | { type: 'highlight'; index: number }
  | { type: 'enter' }
  | { type: 'select'; index: number }
  | { type: 'clear' }
  | { type: 'sync'; value: string };

export function initialComboboxState(value = ''): ComboboxState {
  return { value, inputValue: value, open: false, options: [], highlighted: -1 };
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Commits a value: it becomes the text, and the list closes. */
const commit = (s: ComboboxState, value: string): ComboboxState => ({
  ...s,
  value,
  inputValue: value,
  open: false,
  highlighted: -1,
});

export function comboboxReducer(s: ComboboxState, a: ComboboxAction): ComboboxState {
  const n = s.options.length;
  switch (a.type) {
    case 'input':
      // Typing narrows the list; the highlight no longer means anything.
      return { ...s, inputValue: a.text, open: true, highlighted: -1 };

    case 'open':
      return s.open ? s : { ...s, open: true };

    case 'close':
    case 'escape':
      // Discard half-typed text: the box always shows the filter that is actually applied.
      return { ...s, open: false, highlighted: -1, inputValue: s.value };

    case 'optionsChanged':
      // A refetch that returns the same list must not throw away the user's place.
      if (sameList(s.options, a.options)) return s;
      return { ...s, options: a.options, highlighted: -1 };

    case 'arrowDown':
      if (n === 0) return { ...s, open: true, highlighted: -1 };
      return { ...s, open: true, highlighted: s.highlighted < 0 ? 0 : (s.highlighted + 1) % n };

    case 'arrowUp':
      if (n === 0) return { ...s, open: true, highlighted: -1 };
      return { ...s, open: true, highlighted: s.highlighted < 0 ? n - 1 : (s.highlighted - 1 + n) % n };

    case 'highlight':
      if (a.index < 0 || a.index >= n || a.index === s.highlighted) return s;
      return { ...s, highlighted: a.index };

    case 'enter': {
      const option = s.highlighted >= 0 ? s.options[s.highlighted] : undefined;
      // Nothing highlighted: free text filters by exactly what was typed.
      return commit(s, option ?? s.inputValue.trim());
    }

    case 'select': {
      const option = s.options[a.index];
      return option === undefined ? s : commit(s, option);
    }

    case 'clear':
      return commit(s, '');

    case 'sync':
      return a.value === s.value ? s : { ...s, value: a.value, inputValue: a.value, highlighted: -1 };
  }
}

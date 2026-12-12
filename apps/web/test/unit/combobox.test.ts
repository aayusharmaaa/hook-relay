import { describe, expect, it } from 'vitest';
import { comboboxReducer, initialComboboxState, type ComboboxAction, type ComboboxState } from '../../src/lib/combobox';

const OPTIONS = ['payment.succeeded', 'payment.failed', 'invoice.paid'];

/** Applies actions in order, starting from `state`. */
const run = (state: ComboboxState, ...actions: ComboboxAction[]) => actions.reduce(comboboxReducer, state);

/** An open combobox showing OPTIONS, nothing highlighted, current value `value`. */
const withOptions = (value = '', options = OPTIONS) =>
  run(initialComboboxState(value), { type: 'open' }, { type: 'optionsChanged', options });

describe('combobox: arrow keys', () => {
  it('ArrowDown from nothing highlights the first option, ArrowUp from nothing the last', () => {
    expect(run(withOptions(), { type: 'arrowDown' }).highlighted).toBe(0);
    expect(run(withOptions(), { type: 'arrowUp' }).highlighted).toBe(2);
  });

  it('ArrowDown moves down and wraps from the last option to the first', () => {
    const s = withOptions();
    expect(run(s, { type: 'arrowDown' }, { type: 'arrowDown' }).highlighted).toBe(1);
    expect(run(s, { type: 'arrowDown' }, { type: 'arrowDown' }, { type: 'arrowDown' }).highlighted).toBe(2);
    expect(run(s, { type: 'arrowDown' }, { type: 'arrowDown' }, { type: 'arrowDown' }, { type: 'arrowDown' }).highlighted).toBe(0);
  });

  it('ArrowUp moves up and wraps from the first option to the last', () => {
    const atFirst = run(withOptions(), { type: 'arrowDown' });
    expect(run(atFirst, { type: 'arrowUp' }).highlighted).toBe(2);
    expect(run(atFirst, { type: 'arrowUp' }, { type: 'arrowUp' }).highlighted).toBe(1);
  });

  it('an arrow key opens a closed list', () => {
    const closed = run(withOptions(), { type: 'close' });
    expect(closed.open).toBe(false);
    expect(run(closed, { type: 'arrowDown' }).open).toBe(true);
  });
});

describe('combobox: Enter', () => {
  it('commits the highlighted option and closes', () => {
    const s = run(withOptions(), { type: 'input', text: 'pay' }, { type: 'arrowDown' }, { type: 'arrowDown' }, { type: 'enter' });
    expect(s).toMatchObject({ value: 'payment.failed', inputValue: 'payment.failed', open: false, highlighted: -1 });
  });

  it('commits typed free text when nothing is highlighted, even if it is not an option', () => {
    const s = run(withOptions(), { type: 'input', text: '  custom.type  ' }, { type: 'enter' });
    expect(s).toMatchObject({ value: 'custom.type', inputValue: 'custom.type', open: false });
  });

  it('commits empty text as an empty value (clears the filter)', () => {
    const s = run(withOptions('invoice.paid'), { type: 'input', text: '' }, { type: 'enter' });
    expect(s).toMatchObject({ value: '', inputValue: '', open: false });
  });

  it('typing after highlighting drops the highlight, so Enter takes the text', () => {
    const s = run(withOptions(), { type: 'arrowDown' }, { type: 'input', text: 'mine' }, { type: 'enter' });
    expect(s.value).toBe('mine');
  });
});

describe('combobox: closing', () => {
  it('Escape closes, keeps the value, and puts the half-typed text back to the value', () => {
    const s = run(withOptions('invoice.paid'), { type: 'input', text: 'pay' }, { type: 'arrowDown' }, { type: 'escape' });
    expect(s).toMatchObject({ value: 'invoice.paid', inputValue: 'invoice.paid', open: false, highlighted: -1 });
  });

  it('close (click outside) behaves like Escape', () => {
    const s = run(withOptions('invoice.paid'), { type: 'input', text: 'pay' }, { type: 'close' });
    expect(s).toMatchObject({ value: 'invoice.paid', inputValue: 'invoice.paid', open: false });
  });
});

describe('combobox: options changing', () => {
  it('resets the highlight when the options change', () => {
    const s = run(withOptions(), { type: 'arrowDown' }, { type: 'arrowDown' });
    expect(s.highlighted).toBe(1);
    expect(run(s, { type: 'optionsChanged', options: ['payment.succeeded', 'payment.refunded'] }).highlighted).toBe(-1);
  });

  it('keeps the highlight when an identical list arrives (a background refetch)', () => {
    const s = run(withOptions(), { type: 'arrowDown' }, { type: 'arrowDown' });
    expect(run(s, { type: 'optionsChanged', options: [...OPTIONS] }).highlighted).toBe(1);
  });
});

describe('combobox: empty list', () => {
  it('arrow keys highlight nothing but still open the list, and Enter commits the text', () => {
    const empty = run(initialComboboxState(), { type: 'optionsChanged', options: [] }, { type: 'input', text: 'zzz' });
    const down = run(empty, { type: 'close' }, { type: 'arrowDown' });
    expect(down).toMatchObject({ open: true, highlighted: -1 });
    expect(run(empty, { type: 'arrowUp' }).highlighted).toBe(-1);
    expect(run(empty, { type: 'arrowDown' }, { type: 'enter' }).value).toBe('zzz');
  });
});

describe('combobox: mouse, clear and sync', () => {
  it('hover highlights and click selects', () => {
    const hovered = run(withOptions(), { type: 'highlight', index: 2 });
    expect(hovered.highlighted).toBe(2);
    expect(run(hovered, { type: 'select', index: 2 })).toMatchObject({ value: 'invoice.paid', open: false });
  });

  it('ignores out-of-range indexes', () => {
    const s = withOptions('x');
    expect(run(s, { type: 'highlight', index: 7 })).toBe(s);
    expect(run(s, { type: 'select', index: -1 })).toBe(s);
  });

  it('clear empties the value and the text', () => {
    expect(run(withOptions('invoice.paid'), { type: 'clear' })).toMatchObject({ value: '', inputValue: '', open: false });
  });

  it('sync takes a value set from outside', () => {
    expect(run(withOptions('a'), { type: 'sync', value: 'b' })).toMatchObject({ value: 'b', inputValue: 'b' });
  });
});

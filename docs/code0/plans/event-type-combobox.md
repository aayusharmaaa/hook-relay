# Event type combobox on the Events page

## Context

The Events page filters by type with a plain text box: you have to know the exact type name, and the list
refetches on every keystroke. This replaces it with a combobox that suggests the project's real types from
`GET /v1/event-types`, each with its 24-hour count. You can still type any text and press Enter to filter by
exactly that.

**Out of scope:**
- other pages
- server changes (the endpoint already exists)
- component tests that render React (the request asks for unit tests of the pure logic)

## Decisions to check before approving

These are my reading of the request; tell me if any should be different.

1. **When the filter changes.**
   - The page's `type` state and how it becomes `?type=` stay exactly as they are (trimmed, exact match).
   - What changes is *when* `type` is set. Today every keystroke sets it. With the combobox, it's set when you:
     - choose an option, by click or by Enter on a highlighted option
     - press Enter on typed text: free text, filtered by exactly that text
     - click ×

     Until then, typing only narrows the suggestions. This follows from "Enter on text that isn't in the list
     filters by exactly that text". Without it, every keystroke would already have filtered, and Enter would
     do nothing.
2. **Esc and click outside.** Both close the list and keep the current filter value. Any half-typed text is
   replaced by the current value again, so the box always shows the filter that is actually applied.
   - The other option is to leave the half-typed text in the box. The box would then show something that
     isn't the filter. I'd avoid that.
3. **Enter on empty text** clears the filter. It's free text, and "exactly that text" is nothing, which is the
   same as ×.
4. **Text that can't be a type** (for example `Payment` or `pay*`) isn't sent to the API, which would answer
   400. The list shows "No matching types", and Enter still filters by that exact text, as today.

## Approach

**1. `apps/web/src/lib/combobox.ts`: a pure reducer, no React and no DOM.**

State: `{ value, inputValue, open, options: string[], highlighted: number }`, where `-1` means nothing is
highlighted.

| Action | Effect |
|---|---|
| `input(text)` | Sets `inputValue`, opens the list, clears the highlight |
| `open` / `close` | `close` also resets `inputValue` to `value` (decision 2) |
| `optionsChanged(types)` | Clears the highlight when the list is different. An identical list (same types, same order), such as after a background refetch, keeps the highlight |
| `arrowDown` / `arrowUp` | Opens the list and moves the highlight. Down from the last option wraps to the first and Up from the first wraps to the last. From nothing highlighted, Down goes to the first and Up to the last. With an empty list nothing is highlighted |
| `highlight(i)` | Mouse hover |
| `enter` | Commits the highlighted option, or else the trimmed `inputValue` (free text). Closes the list |
| `select(i)` | Click on an option. Commits it and closes the list |
| `escape` | Same as `close` |
| `clear` | Sets `value` and `inputValue` to `''` and closes the list |
| `sync(value)` | A change from outside (the page's `type`) |

The component stores the state with `useState` and passes each action through the reducer. When `value`
changes, it calls `onChange(value)`. So the reducer decides everything, and the component only renders and
forwards events.

**2. `apps/web/test/unit/combobox.test.ts`.** The existing `unit` vitest project picks it up. It's written
before the component.

| Case | Expected |
|---|---|
| Down/Up wrap-around | Last → first, first → last, and nothing highlighted → first / last |
| Enter on a highlighted option | Commits that option and closes the list |
| Enter on free text | Commits the trimmed text, including text that isn't an option |
| Enter on empty text | Commits `''` |
| Esc | Closes the list, keeps `value`, and resets the half-typed text |
| Options change | The highlight resets when the list changes and stays when it's identical |
| Empty list | Arrows highlight nothing, the list still opens (to show "No matching types"), and Enter commits the free text |
| Hover then click | Commits the clicked option |
| Clear | Empties `value` and `inputValue` |

`apps/web/tsconfig.json` will also include `test`, so `npm run typecheck` covers this file, as it already
does for the API tests. Without that change, the web tests are never typechecked.

**3. `apps/web/src/lib/api.ts`.**
- **Type:** `EventTypeSummary { type: string; count24h: number; lastSeenAt: string }`.
- **Hook:** `useEventTypes(q, { enabled })`.
  - It debounces `q` by 200 ms with a small `useDebouncedValue` hook in `apps/web/src/lib/useDebouncedValue.ts`.
  - It skips `q` values that don't match `^[a-z0-9_.]*$` (decision 4).
  - It calls `useQuery({ queryKey: ['event-types', q], queryFn: () => api.get(...) })`, which is the pattern
    the pages use.
  - `placeholderData: keepPreviousData` keeps the old suggestions on screen while the new ones load.
  - `enabled` is set only while the list is open, so loading the page doesn't fetch types.

**4. `apps/web/src/components/EventTypeCombobox.tsx`.**

*Accessibility (WAI-ARIA combobox pattern, list autocomplete):*
- The `<input role="combobox">` has `aria-expanded`, `aria-controls`, `aria-autocomplete="list"`, and
  `aria-activedescendant` pointing at the highlighted option's id.
- The options are a `<ul role="listbox">` of `<li role="option" aria-selected>`. Ids come from `useId()`.
- Loading, empty and error messages sit in an `aria-live="polite"` area inside the popover.

*Keyboard and mouse:*
- ArrowDown/ArrowUp, Enter and Escape are handled on the input (with `preventDefault`).
- The highlighted option is scrolled into view with `block: 'nearest'`.
- Options use `onMouseDown` with `preventDefault`, so a click doesn't take focus away from the input.
- A `pointerdown` listener on the document closes the list on a click outside.

*What each option shows:* the type in monospace, and its 24-hour count, right-aligned in `tabular` digits
and labelled "events in the last 24 hours". Types with a count of 0 are dimmed (`text-faint`) but still
selectable.

*States:*
- **Loading** (the first fetch): a `LoaderCircle` row.
- **Empty:** "No matching types".
- **API error:** "Couldn't load event types", but free text with Enter keeps working.

*The × button:* shown when a value is set. It's a ghost icon button labelled "Clear event type filter". It
dispatches `clear` and puts focus back in the input.

*Styling:*
- The input keeps the same look as the current one: `Input`'s classes, `h-9 w-64 pl-8 font-mono`, and the
  `Search` icon.
- The popover follows Card and Dialog: `rounded-xl border-line-strong bg-surface shadow-2xl shadow-black/50`.

*Motion:*
- The popover opens with `AnimatePresence` and the same no-bounce spring as Dialog
  (`{ type: 'spring', bounce: 0, duration: 0.25 }`, from `opacity 0, y -4, scale 0.98`).
- The highlight is one shared `motion.span` with `layoutId` that springs between options, as in Segmented
  (`bounce 0, duration 0.3`).
- Reduced motion is respected: the existing `<MotionConfig reducedMotion="user">` turns off the movement and
  scaling, and the CSS rule for `prefers-reduced-motion` shortens the remaining transitions. No new code is
  needed for this.

**5. `apps/web/src/pages/Events.tsx`.**
- Replace the `<div className="relative">…<Input aria-label="Filter by event type">…</div>` block with
  `<EventTypeCombobox value={type} onChange={setType} />`. Keep `aria-label="Filter by event type"` on the
  input.
- `type`, `setType`, the query key and the `params.set('type', type.trim())` line don't change.
- `Input` and `Search` are removed from the Events imports if nothing else there uses them.

**6. Checks that the tests can fail.** I'll break the reducer twice, run the full suite each time, and
report which tests fail before restoring it.
- **Wrap-around removed:** the highlight stops at the ends instead of wrapping. The wrap-around tests should
  fail.
- **Enter ignores free text:** Enter with nothing highlighted does nothing. The free-text and empty-list
  Enter tests should fail.

## Risks

- **No automated browser test.** Nothing renders the component, so focus, ARIA wiring, click-outside and
  animation are only checked by building and by looking. Below is a short list of things to check by hand.
  If you want rendered tests (Testing Library with jsdom), that adds new dev dependencies, so I'd plan it
  separately.
- **The extra request.** Debouncing and fetching only while the list is open keep it to one request after
  typing stops.

**Undo:** revert the commit. There are no server or data changes.

## Verification

In Command Prompt syntax:

- `set MONGO_URL=mongodb://localhost:27017&& npx vitest run`: the full suite passes, including the new
  `combobox` unit tests. The two "break it on purpose" runs are made with this same command.
- `npm run typecheck && npm run build -w @hookrelay/web`: typecheck is clean (now including
  `apps/web/test`), and the dashboard builds.

**To check by hand,** on the Events page after `docker compose up --build -d`:
- Focus the box: the types appear with their counts, and 0-count types are dimmed.
- Arrows move and wrap. Enter picks an option.
- Type `foo` and press Enter: the filter is `foo`.
- Esc and clicking outside close the list. The × button clears the filter.
- With the operating system's reduced-motion setting on, the popover appears without sliding or scaling.

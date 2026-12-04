# Modern Date Range Selector Reference

Load this file when designing or implementing date range pickers, booking calendars, reporting period selectors, or multi-month range overlays.

## 1. Pattern Selection & Responsive Anatomy

- **When to use a Date Range Selector:** Hotel/travel bookings, analytics dashboards, billing/reporting periods, or scheduling windows where day-of-week context and duration matter.
- **When NOT to use a Calendar Grid:** Distant historical dates (birthdates, passport expiry)—use segmented numeric fields or three labeled inputs instead.
- **Desktop Layout (`>= 640px`):**
  - Anchored popover (`role="dialog"`) positioned below paired Start/End trigger fields (aligned to inline-start edge with flip fallback).
  - **Presets Rail** (left sidebar for analytics/reporting): `Today`, `Yesterday`, `Last 7 days`, `Last 30 days`, `This month`, `Last 90 days`, `Year to date`. Clicking a preset applies immediately (`< 30ms` target) or updates draft state with live summary feedback.
  - **Dual-Month Calendar Panels:** Two consecutive months side-by-side (left = start month, right = next month) so ranges crossing month boundaries stay visible without paging.
  - **Fixed 6-Row Month Grid:** Always render 6 rows per month so switching months never causes vertical popover jumping or layout shift.
  - **Footer / Summary Bar:** Display explicit human-readable range + duration (`"Jun 12 – Jun 18, 2026 · 6 nights"` or `"7 days"`), active selection prompt (`"Select start date"` -> `"Select end date"`), and `Cancel` / `Apply` buttons (mandatory when time selection or expensive backend refetches are attached; optional for lightweight date-only filters).
- **Mobile Layout (`< 640px`):**
  - Collapse from dual-month popover to a **single-month bottom sheet or full-screen modal** with `16px` horizontal viewport margins.
  - Enforce **`>= 44×44px` (`48×48px` ideal)** touch targets on every day cell.
  - Provide a clear edit toggle or direct editable input fields so users can type dates manually without scrolling through many months.

## 2. Visual State Hierarchy for Range Cells

Apply `font-variant-numeric: tabular-nums` across the entire grid so day columns align vertically. Distinguish every cell state clearly without relying on color alone:

| Cell State | Data Attribute / Hook | Visual Treatment |
| --- | --- | --- |
| Default day in month | — | Primary ink, transparent background, centered numeral |
| Outside current month | `[data-outside-month]` | Muted ink (or hidden in dual-month view to avoid duplicate-day confusion) |
| Today (unselected) | `[data-today]` | Subtle 1px `--border-hair` ring or `4px` indicator dot beneath numeral + `aria-current="date"` |
| Range Start Cap | `[data-selection-start]` | Solid `--accent` fill + `--accent-ink` text, rounded inline-start corners (`border-start-start-radius`, `border-end-start-radius`) |
| Range End Cap | `[data-selection-end]` | Symmetrical solid `--accent` fill + `--accent-ink` text, rounded inline-end corners |
| In-Range Days | `[data-selected]` (between start/end) | Continuous lighter tint (`--accent-soft`), zero horizontal gap between adjacent cells so the ribbon reads as one unified bar |
| Hover Preview Trail | `[data-hovered]` / preview | Immediate (`0ms` delay, `< 16ms` render target) soft tinted preview spanning from anchor start date to hovered candidate end date |
| Unavailable / Blocked | `[data-unavailable]` / `aria-disabled="true"` | Dimmed ink + diagonal strike or line-through; keep in grid reading order (never hide) so screen readers announce it as unavailable |
| Keyboard Focus | `:focus-visible` | High-contrast 2px ring (`>= 3:1` non-text contrast) with offset so it remains crisp on solid accent caps |

## 3. Interaction & Edge-Case Rules

- **Direct Manual Input:** Always pair the calendar popover with editable Start and End date inputs (preferably individually focusable date segments via React Aria `DateField` so locale order and partial edits never fight parsing). Show explicit format hints tied via `aria-describedby` and tolerate `/`, `-`, and `.` delimiters when typing freely.
- **Auto-Advance & Partial Edits:** Picking a start date immediately advances the active state to `"Select end date"`. Clicking the Start field when a range already exists should let the user adjust the start date without wiping a valid end date.
- **Reverse Selection:** If the user selects a second date earlier than the first, gracefully auto-swap start and end (or restart the range from the earlier date—pick one consistent rule and never emit an inverted `end < start` range).
- **Single-Day Ranges:** Permit `start === end` (e.g., `"Today"` preset or 1-day analytics report) unless the domain strictly requires `>= 2` days (such as hotel nights), in which case enforce `minRange` cleanly.
- **Boundary Edge Cases:** Explicitly handle ranges spanning across both dual-month panels, crossing year boundaries (`Dec 28 – Jan 5`), leap-year `Feb 29`, and `isDateUnavailable` blackout dates (prevent spanning over unavailable dates unless `allowsNonContiguousRanges` is explicitly enabled).

## 4. Timezone-Safe State Modeling

Never represent calendar dates as JavaScript `Date` objects parsed from `YYYY-MM-DD` strings (which evaluate as UTC midnight and shift backward by one day west of UTC).

- **React Recommended Stack:** Use **`react-aria-components`** (`DateRangePicker`, `DateInput`, `DateSegment`, `RangeCalendar`, `CalendarGrid`, `CalendarCell`) paired with **`@internationalized/date`** (`CalendarDate`, `parseDate`, `today`, `getLocalTimeZone`). React Aria is available as a first-class shadcn/ui base (`shadcn init --base aria`) and natively supports 13 calendar systems, RTL, DST-safe math, and touch drag selection.
- **Framework-Agnostic / Vanilla JS:** Model range dates with **ES2026 `Temporal.PlainDate`** (feature-detect and dynamically load `temporal-polyfill` where Safari or older engines lack native support) or immutable `YYYY-MM-DD` strings. Format for display using `Intl.DateTimeFormat(userLocale, { dateStyle: 'medium' })`.
- **Committed Wire Value:** Serialize ranges cleanly as ISO-8601 intervals (`2026-06-12/2026-06-18`) or `{ start: '2026-06-12', end: '2026-06-18' }`. Only attach IANA time zones (`Temporal.ZonedDateTime`) when exact clock times are selected.

## 5. WAI-ARIA APG Date Picker Dialog & Keyboard Map

Follow the WAI-ARIA APG Date Picker Dialog grid model strictly:

- **Dialog Container:** `role="dialog"` with `aria-modal="true"` (or non-modal popover with focus management) and accessible name referencing the visible month/year heading (`aria-labelledby`).
- **Calendar Table:** Real semantic `<table>` with `role="grid"`. Abbreviated weekday headers (`Su`, `Mo`, `Tu`) must expose full names via `<th abbr="Sunday">` or `aria-label="Sunday"`.
- **Live Month Announcements:** Wrap each visible month/year heading in `aria-live="polite"` so paging months announces the new month to screen readers without moving focus out of the grid.
- **Roving `tabindex`:** Exactly **one** day cell button inside the calendar grid has `tabindex="0"` at any time (all others `tabindex="-1"`). On dialog open, focus moves to the selected start date—or today if none is selected.
- **Trigger Accessible Name:** Update the calendar button's accessible label after selection (e.g., `"Change date range, June 12 to June 18, 2026"`) so screen-reader users hear confirmation when focus returns on close.

| Key | Behavior Inside Calendar Grid |
| --- | --- |
| `ArrowLeft` / `ArrowRight` | Previous / next day (crosses month boundaries cleanly) |
| `ArrowUp` / `ArrowDown` | Same weekday in previous / next week (`-7` / `+7` days) |
| `Home` / `End` | First / last day of the current week |
| `PageUp` / `PageDown` | Same day in previous / next month |
| `Shift + PageUp` / `Shift + PageDown` | Same day in previous / next year |
| `Enter` / `Space` | Commit start date (first press), then end date (second press) |
| `Escape` | Discard draft changes, close dialog, restore focus to trigger button |
| `Tab` / `Shift + Tab` | Cycle through presets, month navigation buttons, the single focused grid cell, and Cancel/Apply |

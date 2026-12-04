---
name: modern-frontend-ui-design
description: Build modern WCAG 2.2 AA web UIs with 4px/8px spacing, fluid type, modern layouts, dropdown menus, and date range selectors. Use when designing or updating web interfaces.
compatibility: Framework-agnostic (HTML/CSS/JS, React, Vue, Svelte, Tailwind). Uses Baseline 2026 CSS (OKLCH, clamp, Container Queries, Subgrid, Popover API, Anchor Positioning) with progressive enhancement for newer selectors.
metadata:
  version: "1.0.0"
  domain: "frontend-ui-design"
---

# Modern Frontend UI Design

Build modern, production-grade web interfaces with an intentional visual point of view, disciplined spacing and typography, and accessible interactive controls.

## Workflow (Four Passes)

Execute every non-trivial UI task in four explicit passes:

1. **Pass 1 — Establish the Design Contract:** Check the project root for an existing `DESIGN.md`, Tailwind theme, or CSS token file and inherit its tokens if present. From a blank canvas, write a compact design plan before coding covering: (a) subject matter and aesthetic direction grounded in the real domain, (b) 4–6 semantic OKLCH color roles supporting light and dark modes, (c) 1 font family (or at most 2 clearly distinct families) plus an optional monospace face, (d) page shell, left-aligned default UI alignment, and density tier (compact operator, balanced SaaS, or spacious editorial), and (e) **one** memorable focal signature while keeping surrounding chrome disciplined.
2. **Pass 2 — Critique Against Generic Defaults:** Review the Pass 1 plan against the Anti-Slop Guardrails below. Replace any cliché default before writing code and briefly note what changed and why.
3. **Pass 3 — Implement With Modular References:** Load only the relative reference file(s) needed for the active task (`references/tokens-and-layout.md` for spacing, fonts, color, dark mode, or grids; `references/dropdown-menus.md` for action menus, selects, comboboxes, submenus, or filter popovers; `references/date-range-selector.md` for date range pickers, booking calendars, or analytics period selectors). Write real, user-facing microcopy in plain language and active voice ("Save changes", not "Submit"; keep action vocabulary identical from trigger to toast).
4. **Pass 4 — Harden and Audit:** Run every applicable item in `references/quality-checklist.md`, then inspect the rendered result and remove at least one unnecessary border, shadow, badge, or decorative flourish before finishing.

## Anti-Slop Guardrails (NEVER / INSTEAD)

- **NEVER** default to purple-cyan gradients, heavy glassmorphism, gradient text on KPIs, nested cards inside cards, or identical rounded card grids with soft gray shadows (`rgba(0,0,0,.1)`). **INSTEAD** establish visual hierarchy through spacing, type scale, subtle OKLCH surface lightness steps, and crisp 1px hairline borders.
- **NEVER** default blindly to Inter, Arial, or Roboto for brand-led or editorial pages, nor force an eccentric display typeface into dense data tables. **INSTEAD** pair expressive display + refined body fonts for brand/editorial pages, and crisp high-legibility UI faces (such as Geist, IBM Plex Sans, Manrope, or intentional Inter backed by distinct color and spacing) for dense SaaS workspaces.
- **NEVER** stack tracked-out `ALL-CAPS` eyebrows above every heading, accent a single word inside headlines with italics or color, append decorative `→` arrows to every button, or join metadata with `A · B · C` dots. **INSTEAD** use sentence case, semantic weight contrast (`500`/`600`), and structural borders or numbering (`01`, `02`) only when encoding genuine sequence.
- **NEVER** animate every section with fade-and-slide-up reveals or bounce/elastic easing. **INSTEAD** use at most one subtle orchestrated entry where justified and crisp functional state transitions (`150–200ms` open, faster close) that honor `prefers-reduced-motion`.

## Core System Rules (Quick Summary)

Follow these defaults; load `references/tokens-and-layout.md` for complete token sheets and CSS formulas.

- **Spacing:** Build page rhythm and inter-component gaps on an **8px (`0.5rem`)** grid (`8, 16, 24, 32, 48, 64px`). Allow **4px (`0.25rem`)** half-steps strictly inside compact controls (buttons, chips, dense rows) and for text line-heights.
- **Geometry:** Enforce concentric nested corners (`--inner-radius: calc(var(--outer-radius) - var(--padding))`). Keep icon outer frames fixed on the grid and apply optical shifts only to asymmetrical artwork inside the wrapper.
- **Typography:** Express all font sizes and `clamp()` bounds in `rem` (never set `html { font-size: 16px }` in `px`). Always combine `rem + vw` in `clamp()` and enforce `max <= 2.5 × min` to satisfy WCAG 1.4.4. Set `font-variant-numeric: tabular-nums` on tables, prices, KPIs, and calendar cells. Keep prose measure between `45ch` and `75ch`. Apply `text-wrap: balance` to headings and `text-wrap: pretty` to body copy.
- **Color:** Define tokens in `oklch(L C H)`. Tint dark-mode neutrals subtly (`C ≈ 0.01–0.02`), raise dark-mode accent lightness (~`+0.15`), lower accent chroma slightly to prevent vibration, and mix hover/tint states toward `--bg-surface` via `color-mix(in oklch, ...)` rather than pure white or black.
- **Layout:** Use **Flexbox** for 1D rows/columns, **CSS Grid** for 2D page/component skeletons, **Subgrid** when sibling cards must align internal titles/footers across rows, **Container Queries (`container-type: inline-size`)** for component responsiveness, and **CSS Logical Properties** (`padding-inline`, `inset-block-start`) for RTL readiness.

## Component Routing

| User Request | Primary Pattern | Load Reference |
| --- | --- | --- |
| Actions list (Edit, Duplicate, Delete) | WAI-ARIA Menu Button (`role="menu"`) + Popover/Anchor or Base UI `Menu` | `references/dropdown-menus.md` |
| Single value choice (<= ~10 items) | Native `<select>` + `@supports (appearance: base-select)` or Base UI `Select` | `references/dropdown-menus.md` |
| Searchable or multi-select list (> ~10 items) | WAI-ARIA Combobox (`role="combobox"` + `role="listbox"`) or Base UI `Combobox` | `references/dropdown-menus.md` |
| Site navigation links dropdown | Disclosure button (`aria-expanded`) + `<nav><ul><li><a>` (never `role="menu"`) | `references/dropdown-menus.md` |
| Booking, reporting, or analytics date range | Dual-month desktop / bottom-sheet mobile Date Range Picker + segmented inputs + presets | `references/date-range-selector.md` |
| Distant historical date (e.g., birthdate) | Masked or segmented text inputs (never force a calendar grid) | `references/date-range-selector.md` |

## Critical Gotchas

- **Top-Layer Clipping:** Never rely on `position: absolute` + `z-index: 9999` inside `overflow: hidden` or `container-type: inline-size` cards; use the HTML `popover` attribute or a portal so overlays render in the top layer.
- **Anchor Name Collisions:** When repeating anchored dropdowns in lists or tables, set `anchor-scope: all` on each component wrapper so menus do not all tether to the last DOM trigger.
- **Popover + Iframe Dismissal:** If a page embeds an `<iframe>`, add `body:has(:popover-open) iframe { pointer-events: none; }` so outside clicks over the iframe still trigger light dismiss.
- **Cross-Browser Progressive Fallbacks:** Never use `popover="hint"` (Chrome-only as of mid-2026); keep base anchor positioning outside `@position-try`; wrap `appearance: base-select` in `@supports (appearance: base-select)`.
- **UTC Midnight Date Bug:** Never parse or store calendar dates via `new Date('YYYY-MM-DD')` (parses as UTC midnight and shifts off-by-one day west of UTC). Use `Temporal.PlainDate`, `@internationalized/date` `CalendarDate`, or plain `YYYY-MM-DD` strings.
- **Focus Ring & Sticky Header Failures:** Never write `outline: none` without a visible `:focus-visible` replacement (and keep a transparent outline for forced-colors mode). Set `scroll-padding-top` on `html` whenever using sticky headers (WCAG 2.4.11).
- **Muted Text Weight Floor:** Never pair the palette's faintest muted ink with a light/regular font weight (`300`/`400`) at caption sizes (`11–12px`); enforce `font-weight: 500` minimum on muted labels.

## Verification Gate

Before declaring work complete, load `references/quality-checklist.md` and verify every applicable item (WCAG 2.2 AA contrast, 24×24px / 44×44px target sizes, full keyboard operation, 200% zoom reflow, and component edge cases).

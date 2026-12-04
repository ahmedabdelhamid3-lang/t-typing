# Pre-Ship Quality & WCAG 2.2 AA Audit Gate

Run this checklist before concluding any UI implementation. Do not ship until every applicable check passes.

## 1. Visual Polish & Anti-Slop Critique
- [ ] **Cohesive Point of View:** Palette (OKLCH), typefaces, and density match the product's real subject matter rather than generic SaaS defaults.
- [ ] **Spacing Discipline:** Layout rhythm uses 8px (`0.5rem`) steps; micro-control spacing and line-heights sit on 4px (`0.25rem`) steps.
- [ ] **Concentric Corners:** Every nested button, image, or menu item obeys `inner-radius = outer-radius - padding`.
- [ ] **Restraint Pass:** At least one unnecessary shadow, border, decorative eyebrow, or redundant wrapper was removed before finalizing.
- [ ] **Real Microcopy:** Buttons use plain active verbs ("Save changes", not "Submit"), labels stay consistent across flows, and error/empty states explain how to proceed.

## 2. Color Contrast & Typography Accessibility
- [ ] **Text Contrast (SC 1.4.3):** Active body text >= `4.5:1`, large text (`>= 18pt` or `14pt bold`) >= `3:1` in both light and dark modes. (Disabled elements are exempt and intentionally dimmed.)
- [ ] **Non-Text Contrast (SC 1.4.11):** Input borders, active states, range caps, and `:focus-visible` indicators meet >= `3:1` contrast against adjacent surfaces.
- [ ] **Muted Weight Floor:** Secondary/caption text at `11–12px` uses `font-weight >= 500` so muted ink stays legible.
- [ ] **Fluid Zoom & Reflow (SC 1.4.4 & 1.4.10):** All `clamp()` typography uses `rem` + `vw` with `max <= 2.5 × min`. Zooming to **200%** and testing at **320px** viewport width produces zero clipped text, overlap, or two-axis scrolling.
- [ ] **Tabular Figures:** All tables, prices, KPIs, and calendar grids apply `font-variant-numeric: tabular-nums`.

## 3. Keyboard, Focus & Target Size (WCAG 2.2 AA)
- [ ] **Full Keyboard Operability (SC 2.1.1 & 2.1.2):** Every control (forms, menus, comboboxes, date range grids) is reachable and operable without a mouse, with zero keyboard traps.
- [ ] **Visible Focus (SC 2.4.7):** Zero occurrences of bare `outline: none` without a high-contrast `:focus-visible` ring (preserving a transparent outline for Windows High Contrast / forced-colors mode).
- [ ] **Focus Not Obscured (SC 2.4.11):** Sticky headers, footers, or floating toolbars never cover a focused element (`scroll-padding-top` set on `html`).
- [ ] **Target Size (SC 2.5.8):** All interactive controls are at least **`24×24` CSS px** (minimum AA) and **`44×44` CSS px** on primary actions and mobile touch surfaces (including mobile calendar day cells).
- [ ] **Reduced Motion:** All transitions and animations honor `@media (prefers-reduced-motion: reduce)`.

## 4. Component-Specific Hardening
- [ ] **Dropdown Menus:** Render in top layer (unclipped by `overflow: hidden`); repeated instances scope `anchor-name` via `anchor-scope: all`; `Escape` restores trigger focus; `role="menu"` is never used on navigation link bars; comboboxes keep focus on `<input>` via `aria-activedescendant`.
- [ ] **Date Range Selector:** Uses timezone-less calendar dates (`Temporal.PlainDate` / `@internationalized/date` / `YYYY-MM-DD`, never UTC-shifted `new Date('YYYY-MM-DD')`); pairs manual text entry with calendar grid; renders fixed 6-row grids; announces month changes via `aria-live="polite"`; collapses to a single-month bottom sheet below `640px`; handles single-day ranges, reverse clicks, leap years, and year boundaries cleanly.

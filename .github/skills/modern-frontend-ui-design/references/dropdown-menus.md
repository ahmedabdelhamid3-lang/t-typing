# Modern Dropdown Menus Reference

Load this file when designing or implementing action menus, native or custom selects, searchable comboboxes, navigation dropdowns, or nested submenus.

## 1. Choose the Right Dropdown Archetype

Never default to `role="menu"` for everything. Match the widget to user intent:

1. **Action Menu (`role="menu"`):** Triggers immediate commands (Edit, Duplicate, Archive, Delete). Supports `menuitem`, `menuitemcheckbox`, `menuitemradio`, separators, and group labels.
2. **Single Select (`<select>` or `listbox`):** Chooses one value from a short predefined list (~3–10 items) without typing to filter.
3. **Combobox (`role="combobox"` + `role="listbox"`):** Filterable select or multi-select with chips for >10 items or type-to-filter workflows. Place `role="combobox"` directly on the focusable `<input>` (ARIA 1.2 pattern—never on a wrapper `<div>`).
4. **Navigation Disclosure:** Opens a list of page links. Use a `<button aria-expanded="false">` toggling a `<ul role="list">` of `<a>` links—never `role="menu"`.

## 2. Visual & Spatial Rules

- **Trigger & Width:** Match menu `min-inline-size` to the trigger width (`anchor-size(inline)` in CSS Anchor Positioning), expanding slightly if labels need room. Cap visible items to **6–8 items** (`max-block-size`) before scrolling, and add `overscroll-behavior: contain` on scrollable lists so wheel scrolling does not scroll the page behind the menu.
- **Typography:** Trigger text `14px` regular (`400`); menu items `13–14px` regular (`500` when selected); group labels `11–12px` semibold muted; optional item descriptions `11–12px` muted with `2px` vertical gap below primary label.
- **Concentric Geometry:** Outer menu padding `4px` (`--space-1`), outer radius `12px`, inner item radius `8px` (`12px - 4px`), item padding `8px 12px` (`min-block-size: 36px` desktop, `44px` touch).
- **Motion:** Animate from the trigger edge (`transform-origin: top left` when anchored below, flipping when anchored above). Open in **150–200ms** (`cubic-bezier(0.2, 0, 0, 1)`), close faster (**100–120ms** or instant). Never add long staggered item delays. Honor `@media (prefers-reduced-motion: reduce)` by removing scale/translate and using an instant or opacity-only transition.

## 3. Modern Vanilla CSS Pattern (Popover API + Anchor Positioning)

Use native `popover="auto"` for free top-layer rendering (unclipped by `overflow: hidden`), Escape dismissal, and outside-click light dismiss. Layer CSS Anchor Positioning (Baseline 2026) and `@starting-style` / `allow-discrete` progressively.

```html
<div class="menu-wrapper">
  <button
    class="menu-trigger"
    popovertarget="row-actions"
    aria-haspopup="menu"
    aria-expanded="false"
    aria-controls="row-actions"
  >
    Actions
  </button>

  <div id="row-actions" class="menu-panel" popover="auto" role="menu">
    <button class="menu-item" role="menuitem">Edit details</button>
    <button class="menu-item" role="menuitem">Duplicate</button>
    <hr class="menu-sep" />
    <button class="menu-item menu-item--danger" role="menuitem">Delete</button>
  </div>
</div>
```

```css
/* Scope anchor names per instance so repeated menus never collide */
.menu-wrapper {
  anchor-scope: all;
}

.menu-trigger {
  anchor-name: --menu-anchor;
}

.menu-panel {
  /* Reset UA popover centering */
  margin: 0;
  inset: auto;
  padding: 0.25rem;
  min-inline-size: max(12rem, anchor-size(inline));
  max-block-size: min(20rem, 60dvh);
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--border-hair);
  border-radius: 0.75rem;
  background: var(--bg-elevated);

  /* Progressive entry/exit animation (falls back cleanly where allow-discrete is unsupported) */
  opacity: 0;
  transform: translateY(-4px) scale(0.98);
  transition: opacity 120ms ease, transform 120ms ease;
  transition:
    opacity 120ms ease,
    transform 120ms ease,
    display 120ms allow-discrete,
    overlay 120ms allow-discrete;
}

/* Baseline 2026 Anchor Positioning with viewport flip fallback */
@supports (anchor-name: --x) {
  .menu-panel {
    position-anchor: --menu-anchor;
    position-area: block-end span-inline-end;
    margin-block-start: 0.25rem;
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
  }
}

.menu-panel:popover-open {
  opacity: 1;
  transform: translateY(0) scale(1);
  transition-duration: 160ms;
}

@starting-style {
  .menu-panel:popover-open {
    opacity: 0;
    transform: translateY(-4px) scale(0.98);
  }
}

/* Ensure clicks over embedded iframes still dismiss open popovers */
body:has(:popover-open) iframe {
  pointer-events: none;
}
```

### Progressive Enhancement for Native `<select>` (`appearance: base-select`)
For simple single-select form controls, enhance native `<select>` safely without breaking Firefox:

```css
@supports (appearance: base-select) {
  select.modern-select,
  select.modern-select::picker(select) {
    appearance: base-select;
  }
  select.modern-select::picker-icon {
    transition: rotate 160ms ease;
  }
  select.modern-select:open::picker-icon {
    rotate: 180deg;
  }
}
```

- Never place interactive links or buttons inside `<option>`.
- Always pair `<select>` with a visible `<label>`.

## 4. React Headless Pattern (Base UI Default)

When building React apps needing identical cross-browser styling, virtualized menus, multi-select comboboxes, or nested submenus, use **Base UI** (`@base-ui/react/menu`, `@base-ui/react/select`, `@base-ui/react/combobox`—shadcn/ui's default base since July 2026):
- Style entry/exit transitions directly via `[data-starting-style]` and `[data-ending-style]`, and derive `transform-origin` from `[data-side="top"|"bottom"|"left"|"right"]`.
- Prefer CSS transitions over `@keyframes` so mid-flight open/close reversals cancel smoothly.
- For hover-triggered nested submenus, enable a **safe triangle / `safePolygon()`** hit zone (built into Floating UI / Base UI) and gate CSS hover triangles inside `@media (hover: hover) and (pointer: fine)` so touch devices never suffer phantom hit blocking.

## 5. Required WAI-ARIA Keyboard Maps

### Action Menu (`role="menu"`)
- **Trigger focused:** `Enter`, `Space`, or `ArrowDown` opens menu and focuses first item; `ArrowUp` opens and focuses last item. Sync `aria-expanded="true|false"` on toggle.
- **Menu open:** `ArrowDown` / `ArrowUp` move roving focus (wrapping at ends); `Home` / `End` jump to first/last item; printable characters perform type-ahead; `Enter` / `Space` invoke item and close; `Escape` closes and returns focus to trigger; `Tab` closes menu.

### Searchable Combobox (`role="combobox"` + `role="listbox"`)
- Keep real DOM focus on `<input>` at all times so typing never breaks; set `autocomplete="off"` on the input.
- Update `aria-activedescendant` to the active option's stable `id` as the user presses `ArrowDown` / `ArrowUp`, and call `scrollIntoView({ block: 'nearest' })` on the active option.
- `Enter` commits the active option and closes the listbox; `Escape` closes without committing and clears `aria-activedescendant`; `Home` / `End` move the text caret inside the input.
- Announce filtered result counts and `"No results found"` via a polite live region (`role="status"` / `aria-live="polite"`), clearing stale `aria-activedescendant` when zero matches remain.

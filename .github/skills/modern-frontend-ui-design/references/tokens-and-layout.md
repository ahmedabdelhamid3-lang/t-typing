# Spacing, Typography, Color, and Layout Reference

Load this file when creating design tokens, styling surfaces/dark mode, configuring type scales, or building responsive component layouts.

## 1. Spacing System (8px Base + 4px Micro-Steps)

Use multiples of **8px (`0.5rem`)** for all layout rhythm, inter-component gaps, and component dimensions. Drop to **4px (`0.25rem`)** half-steps strictly inside compact components (icon-to-label gaps, badges, compact table rows, button padding) and for text line-heights. Express spacing in `rem` so UI scales cleanly with user root font preferences (leave only `1px` hairline borders in `px`).

| Token | Value | Use Case |
| --- | --- | --- |
| `--space-1` | `0.25rem` (4px) | Micro-gap inside chips, icon-to-label, compact badges |
| `--space-2` | `0.5rem` (8px) | Default gap between tightly related controls (input + helper) |
| `--space-3` | `0.75rem` (12px) | Compact table row padding, small button horizontal padding |
| `--space-4` | `1rem` (16px) | Standard card padding, form field spacing, default button horizontal padding |
| `--space-5` | `1.25rem` (20px) | Medium dialog padding, comfortable group separation |
| `--space-6` | `1.5rem` (24px) | Section separation inside panels, outer card margins |
| `--space-8` | `2rem` (32px) | Major section breaks, sidebar/canvas gutters |
| `--space-12` | `3rem` (48px) | Page-level vertical rhythm |
| `--space-16` | `4rem` (64px) | Hero and major marketing band breathing room |

### Concentric Border Radii & Optical Alignment
- **Concentric Corners:** Never give a nested element the same border-radius as its padded container. Compute inner radii mathematically:

```css
.card {
  --card-radius: 1rem;     /* 16px */
  --card-padding: 0.5rem;  /* 8px */
  border-radius: var(--card-radius);
  padding: var(--card-padding);
}
.card > .card-inner {
  border-radius: max(0.25rem, calc(var(--card-radius) - var(--card-padding)));
}
```

- **Optical Icon Alignment:** Keep the outer icon wrapper fixed on the grid (e.g., `16px`, `20px`, or `24px`) so button dimensions and touch targets never shift. Apply subtle optical offsets (`1–2px`) only to the SVG artwork inside asymmetrical icons (such as play triangles or directional chevrons) evaluated at 100% display scale.

## 2. Typography Scale & Fluid Accessibility

Define **semantic roles** (`--text-body`, `--text-label`, `--text-heading-section`), not raw size names. Limit regular screen usage to 4–5 active sizes.

| Role | Size | Line-Height (4px Grid) | Weight | Tracking | Notes |
| --- | --- | --- | --- | --- | --- |
| Caption / Badge | `0.6875–0.75rem` (11–12px) | `1rem` (16px) | `500` (min if muted) | `+0.01em` | Never pair muted ink with weight `< 500` |
| UI Control / Compact | `0.875rem` (14px) | `1.25rem` (20px) | `400` / `500` labels | `+0.01em` on buttons | Buttons: `line-height: 1`, centered by padding |
| Body Default | `1rem` (16px) | `1.5rem` (24px / 1.5×) | `400` | `0` | Keep >=16px on mobile; measure `45–75ch` |
| Card / Subheading | `1.125–1.25rem` (18–20px) | `1.5–1.75rem` (24–28px) | `600` | `-0.01em` | Truncate 1-line card titles cleanly |
| Section Heading | `1.5–2rem` (24–32px) | `1.2×` (`1.75–2.5rem`) | `600` | `-0.02em` | Apply `text-wrap: balance` |
| Display / Hero | `clamp(2.25rem, ..., 4rem)` | `1.05–1.15×` | `600–700` | `-0.03em` | Max must be `<= 2.5 × min` |

### Mandatory Typography Rules
- **WCAG 1.4.4 Fluid `clamp()` Formula:** Never use pure `vw` or `px` in `clamp()`. Calculate `preferred = intercept(rem) + slope(vw)` across `[v_min, v_max]`, and keep `max <= 2.5 × min`:

```css
/* Scales smoothly from 1.5rem (24px) at 360px to 3rem (48px) at 1280px (ratio 2.0x <= 2.5x) */
:root {
  --text-page-title: clamp(1.5rem, 0.913rem + 2.609vw, 3rem);
  --text-section: clamp(1.25rem, 1.054rem + 0.87vw, 1.75rem);
}
```

- **Numeric Alignment:** Apply `font-variant-numeric: tabular-nums;` on table cells, KPI counters, timers, prices, and calendar day grids so digits stack vertically without layout jitter. Right-align numeric table columns.
- **Line Wrapping & Measure:** Apply `text-wrap: balance` on headings (`h1–h4`) and `text-wrap: pretty` on body copy. Constrain prose blocks with `max-inline-size: 65ch;` (acceptable range `45–75ch`; slightly taller line-height for serif body copy).

## 3. Perceptually Uniform OKLCH Color & Surfaces

Use `oklch(L C H)` so equal lightness steps produce equal perceived contrast across hues. Pair `color-scheme: light dark` with `light-dark()` and `color-mix(in oklch, ...)` so component states adapt automatically without duplicating stylesheets.

```css
:root {
  color-scheme: light dark;
  --brand-hue: 255;

  /* Surfaces (tinted neutrals with subtle brand chroma C = 0.005–0.015) */
  --bg-canvas:   light-dark(oklch(0.985 0.004 var(--brand-hue)), oklch(0.145 0.012 var(--brand-hue)));
  --bg-surface:  light-dark(oklch(1.000 0.000 0),                oklch(0.185 0.014 var(--brand-hue)));
  --bg-elevated: light-dark(oklch(1.000 0.000 0),                oklch(0.225 0.016 var(--brand-hue)));

  /* Ink & Borders */
  --text-primary: light-dark(oklch(0.20 0.018 var(--brand-hue)), oklch(0.95 0.008 var(--brand-hue)));
  --text-muted:   light-dark(oklch(0.46 0.015 var(--brand-hue)), oklch(0.72 0.012 var(--brand-hue)));
  --border-hair:  light-dark(oklch(0.90 0.008 var(--brand-hue)), oklch(1 0 0 / 12%));

  /* Accent: raise lightness ~+0.15 and taper chroma in dark mode */
  --accent:       light-dark(oklch(0.54 0.19 var(--brand-hue)),  oklch(0.71 0.15 var(--brand-hue)));
  --accent-ink:   light-dark(oklch(0.99 0.004 var(--brand-hue)), oklch(0.15 0.02 var(--brand-hue)));

  /* Derived states mix toward surface/ink, never hardcoded pure white/black */
  --accent-soft:  color-mix(in oklch, var(--accent) 14%, var(--bg-surface));
  --accent-hover: color-mix(in oklch, var(--accent) 88%, var(--text-primary));
}
```

- **Elevation Strategy:** On light surfaces, combine crisp 1px `--border-hair` with restrained multi-layer elevation shadows only for floating overlays (menus, popovers, dialogs). On dark surfaces, communicate elevation primarily via lighter surface steps (`--bg-canvas` -> `--bg-surface` -> `--bg-elevated`) and semi-transparent hairline borders (`oklch(1 0 0 / 12%)`).
- **Mid-Lightness Warning:** Avoid placing small text over mid-lightness backgrounds (`L = 0.55–0.65`) where neither black nor white easily clears WCAG 4.5:1.

## 4. Layout Architecture (Container-First + Subgrid + RTL)

Walk this decision tree top-to-bottom for every layout container:
1. **1D row or column of items?** Use **Flexbox** (`display: flex`).
2. **Nested children must align across sibling cards (titles, descriptions, footers)?** Use **CSS Subgrid** (`grid-template-rows: subgrid`).
3. **2D page shell or dashboard grid?** Use **CSS Grid** (`display: grid`).
4. **Component must adapt to its slot (sidebar vs. main column)?** Use **Container Queries** (`container-type: inline-size`), reserving `@media` queries for macro page-shell breakpoints.
5. **Overlay tethered to a trigger?** Use **Popover API + CSS Anchor Positioning** (never `position: absolute` trapped inside `overflow: hidden`).

```css
/* Resilient Card Grid: Container Queries + Subgrid + Logical Properties */
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
  gap: var(--space-6);
}

.card-slot {
  container-type: inline-size;
  display: grid;
  grid-row: span 3;
  grid-template-rows: subgrid;
  row-gap: var(--space-3);
  padding-block: var(--space-5);
  padding-inline: var(--space-5);
  border: 1px solid var(--border-hair);
  border-radius: 1rem;
  background: var(--bg-surface);
}

@container (inline-size >= 28rem) {
  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--space-4);
  }
}
```

- **Logical Properties Everywhere:** Use `margin-inline`, `padding-block`, `inset-inline-start`, `border-start-start-radius`, and `inline-size` instead of `left`/`right`/`width` so setting `<html dir="rtl">` flips layout geometry automatically.
- **Sticky Header Scroll Offset:** Always add `html { scroll-padding-top: calc(var(--header-height) + 1rem); }` so keyboard-focused elements are never hidden behind sticky navigation (WCAG 2.4.11).

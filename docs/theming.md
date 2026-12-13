# Theming & Personalization Guide

Pantrybox (`grocy_frontend`) uses a layered **semantic CSS design-token architecture** with five built-in themes, automatic system appearance switching, and a WCAG-validated custom theme builder. See [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) for the complete design standard.

## Built-in Themes

Each built-in theme's color palette has a single source of truth in `frontend/src/styles/themes/<id>.css`, defining both `:root[data-theme="<id>"]` (active document) and `[data-theme-preview="<id>"]` (Settings preview swatch).

| Theme ID | Name | Background | Surface | Primary | Text | Accent Tint |
| --- | --- | --- | --- | --- | --- | --- |
| `everyday` *(default)* | Everyday | `#F5F7FA` | `#FFFFFF` | `#315C95` | `#26374D` | `#DCE8F6` |
| `family-planner` | Family Planner | `#F5F2FA` | `#FFFFFF` | `#6A589C` | `#3C344A` | `#E8DFF6` |
| `cookbook` | Cookbook | `#FAF6F2` | `#FFFFFF` | `#A24E34` | `#37332F` | `#F2DCD0` |
| `blush` | Blush | `#FFF3F7` | `#FFFFFF` | `#B43E72` | `#482838` | `#F8D8E7` |
| `midnight` | Midnight | `#141922` | `#222A36` | `#90B9F4` | `#EDF2F9` | `#33445C` |

## Fixed vs. Automatic System Appearance

In **Settings → Appearance**, users can choose between:

- **Fixed theme** *(default for new devices: Everyday)* — keeps one built-in or custom theme active regardless of OS mode, chosen via a native radio group (`Tab` + Arrow keys).
- **Match device (Auto)** — follows `(prefers-color-scheme: dark)` live without requiring a page reload, switching between the user's preferred **Light mode theme** (default: `Everyday`) and **Dark mode theme** (default: `Midnight`). Custom themes can be selected in either slot.

Legacy preferences (`slate-cobalt`, `graphite-copper`, `midnight-pantry`) and v1 `appearance: "system"` / `appearance: "dark"` preferences migrate automatically without losing household name, dashboard layout, saved-list sections, text size, spacing, or start screen settings.

## Custom Themes

Users can select **Custom theme** and pick custom accent, background, and card surface colors. `frontend/src/theme/colorContrast.ts` validates and adjusts incompatible surfaces, backgrounds, accents, and hover shades while enforcing WCAG 2.2 AA contrast:

- `>= 4.5:1` for primary text, muted text, soft-accent text, and button labels on both normal and hover states.
- `>= 3.0:1` for interactive control boundaries (`--border-strong`), primary controls against surfaces, and `--focus-ring`.
- Displays a clear inline notice whenever user-selected colors are adjusted for readability, and never silently returns a failing fallback.

## Isolation Guarantee

All appearance preferences are stored locally in the browser (`localStorage` key `pantrybox.preferences.v1`). Theme preferences are never written to Grocy and never affect TRMNL e-ink rendering.

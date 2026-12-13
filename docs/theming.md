# Theming & Personalization Guide

Pantrybox (`grocy_frontend`) uses a layered **semantic CSS design-token architecture** with five built-in themes and a WCAG-validated custom theme builder. See [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) for the complete design standard.

## Built-in Themes

| Theme ID | Name | Background | Surface | Primary | Text | Accent Tint |
| --- | --- | --- | --- | --- | --- | --- |
| `everyday` *(default)* | Everyday | `#F5F7FA` | `#FFFFFF` | `#315C95` | `#26374D` | `#DCE8F6` |
| `family-planner` | Family Planner | `#F5F2FA` | `#FFFFFF` | `#6A589C` | `#3C344A` | `#E8DFF6` |
| `cookbook` | Cookbook | `#FAF6F2` | `#FFFFFF` | `#A24E34` | `#37332F` | `#F2DCD0` |
| `blush` | Blush | `#FFF3F7` | `#FFFFFF` | `#B43E72` | `#482838` | `#F8D8E7` |
| `midnight` | Midnight | `#141922` | `#222A36` | `#90B9F4` | `#EDF2F9` | `#33445C` |

Legacy theme preferences (`slate-cobalt`, `graphite-copper`, `midnight-pantry`) migrate automatically to `everyday`, `cookbook`, and `midnight` without losing other settings.

## Custom Themes

Users can select **Custom theme** in **Settings → Appearance** and pick custom accent, background, and card surface colors. `frontend/src/theme/colorContrast.ts` derives accessible foreground, muted text, border, tint, and focus-ring tokens while enforcing WCAG 2.2 AA contrast (`>= 4.5:1` text and buttons, `>= 3:1` focus indicator) with automatic safe fallbacks.

## Isolation Guarantee

All appearance preferences are stored locally in the browser (`localStorage` key `pantrybox.preferences.v1`). Theme preferences are never written to Grocy and never affect TRMNL e-ink rendering.

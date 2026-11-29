# Pantrybox TRMNL dashboard (Phase 8A2)

A full-screen [TRMNL](https://trmnl.com/) private-plugin view for the **Original TRMNL** (800 × 480, 1-bit/2-bit e-ink). It shows tonight's dinner, grocery counts, low stock, the next three dinners and when the snapshot was taken.

This phase is **local visual implementation only**. Nothing here creates a TRMNL plugin, stores a webhook URL or credential, sends data anywhere, or runs `trmnlp push`. The future publisher (Phase 8B) will post the Phase 8A1 projection as `{"merge_variables": <projection>}`.

## Files

| Path | Purpose |
| --- | --- |
| `src/full.liquid` | The full-screen view (TRMNL framework 3.4 markup + Liquid) |
| `src/settings.yml` | Plugin definition: `strategy: webhook`, framework pinned to 3.4.0. No `id`, URL or secret |
| `.trmnlp.yml` | Local preview config. **Generated** — it embeds the `normal` fixture as merge variables |
| `fixtures/*.json` | Synthetic payloads: `normal`, `empty`, `multiple_dinners`, `unavailable`, `partial`, `long_names` |
| `tests/plugin_spec.rb` | `trmnlp test` specs: every fixture on 1-bit and 2-bit OG screens, plus state-specific checks |
| `.gitignore` | Keeps `_build/` and `report/` (generated previews) out of Git |

Mashup views (`half_horizontal`, `half_vertical`, `quadrant`) are intentionally absent; see limitations.

### Fixtures come from the real projector

`backend/tests/trmnl_fixtures.py` builds fictional dashboards and runs them through `app.trmnl_projection`, so the fixtures always match the schema-version-1 contract. `backend/tests/test_trmnl_fixtures.py` fails if the committed fixtures or `.trmnlp.yml` drift. To regenerate after changing the projector or scenarios:

```sh
cd backend
.venv/Scripts/python tests/trmnl_fixtures.py   # POSIX: .venv/bin/python
```

## Local preview

Requires Docker Desktop (running) and the official [`trmnl/trmnlp`](https://github.com/usetrmnl/trmnlp) image. Run from this `trmnl/` directory. Verified with trmnlp 0.34.1.

PowerShell:

```powershell
docker run --rm -p 127.0.0.1:4567:4567 -v "${PWD}:/plugin" trmnl/trmnlp serve   # live preview: http://127.0.0.1:4567
docker run --rm -v "${PWD}:/plugin" trmnl/trmnlp lint                             # framework/best-practice lint
docker run --rm -v "${PWD}:/plugin" trmnl/trmnlp test --report report             # all fixtures; open report/index.html
docker run --rm -v "${PWD}:/plugin" trmnl/trmnlp build --png                      # _build/full.png (1-bit, normal fixture)
```

Git Bash on Windows needs `MSYS_NO_PATHCONV=1` and a Windows path, e.g. `MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/plugin" trmnl/trmnlp lint`. On macOS/Linux use `-v "$(pwd):/plugin"`; on Linux Engine the generated `_build/`/`report/` files may be owned by root. The `bin/trmnlp` wrapper that `trmnlp init` scaffolds is omitted because it did not run under Git Bash on Windows; the commands above are equivalent. The `.github/workflows/trmnl.yml` deploy workflow that `trmnlp init` scaffolds is deliberately **not** included.

`serve` shows the `normal` fixture. To look at another scenario interactively, temporarily paste that fixture's JSON over the `variables:` value in `.trmnlp.yml` (the backend fixture test will flag the edit until you regenerate). The test report renders all six scenarios on both bit depths.

The preview loads the framework stylesheet/scripts from trmnl.com and TRMNL's public device list; it sends no Pantrybox data.

## Layout

```
┌───────────────────────────────────────────┬────────────────────┐
│ [Tonight] Sunday 15 November              │ [Groceries]        │
│ Turkey chili            (1–3 dinners,     │  3  to buy         │
│ Cornbread                size by count)   │     of 7 entries   │
│ (+ 2 more)                                │ [Low stock]        │
│                                           │  3  products       │
│                                           │     running low    │
│                                           │  Coffee beans      │
│                                           │  Basmati rice      │
│                                           │  (+ 1 more)        │
├·····························································──┤
│ Mon 16 Nov          │ Tue 17 Nov          │ Wed 18 Nov         │
│ Sheet-pan gnocchi   │ Nothing planned     │ Mushroom risotto   │
│                     │                     │ Garden salad       │
├─────────────────────┴─────────────────────┴────────────────────┤
│ Pantrybox                          Updated Sun 15 Nov, 6:30 PM │
└────────────────────────────────────────────────────────────────┘
```

- **Tonight** (primary): 1 dinner → `title--xxlarge` (2 lines max); 2 → `title--xlarge` (2 lines each); 3 → `title--large` (1 line each). The projection's `more` becomes an outlined “+ N more” chip.
- **Groceries / Low stock** (secondary): large tabular numbers; low stock lists the first two names and “+ N more”.
- **Upcoming**: three equal columns; up to two dinners each, one line per name.
- **Footer**: the framework title bar, with the projection's `updated_at` shown as a 12-hour household-local time.

### States (no reliance on color)

| Projection status | Tonight | Upcoming day | Groceries / Low stock |
| --- | --- | --- | --- |
| `planned` / `available` | Dinner names | Dinner names | Count + caption |
| `not_planned` / `empty` | “Nothing planned” headline | “Nothing planned” | `0` + “List is empty” / “Nothing running low” |
| `unavailable` | “Dinner unavailable” headline | Outlined **Unavailable** chip | Outlined **Unavailable** chip, no number |
| payload missing or `schema_version` ≠ 1 | “Waiting for Pantrybox data”, no timestamp | — | — |

### Safety and robustness

- Every projected string is printed with Liquid's `escape`; names such as `<b>Mac & "Cheese"</b> <script>` render as literal text (tested).
- Counts pass through `plus: 0`, so only numbers can be printed.
- Long text is bounded twice: the projector truncates names to 32 characters, and the view clamps each name to its line budget with `data-clamp`.
- `updated_at` is formatted by slicing the ISO string the projector produced (already household-local), so TRMNL's account time zone cannot shift it. Dates use Liquid's `date` filter on date-only strings.
- Hidden meal-plan notes arrive as “Dinner note (hidden)” from the projector and are shown as-is.
- The upcoming row uses `gap--none` + `pr--16` so all three columns start on whole pixels; a scaled gap put the middle column on a half pixel, which made its text visibly heavier on 1-bit screens.

## Verification (synthetic data only)

- `trmnlp lint`: all checks pass. Three findings are accepted in `.trmnlp.yml` with reasons: `webhook_url_shown` and `author_contact_method` (public-recipe publishing rules; this is a private plugin) and `layouts_have_content` (mashup views out of scope).
- `trmnlp test`: 19 examples — six fixtures × {1-bit `og_png`, 2-bit `og_plus`} with no page problems, leaked values (`null`, `undefined`, raw Liquid …) or overflow, plus per-state content checks, escaping and the waiting state.
- Backend: `test_trmnl_fixtures.py` keeps fixtures identical to projector output, under the 2 KiB budget, and free of private note text.

## Known limitations

- Rendered by trmnlp (Firefox + the published framework) only; **not yet seen on a physical TRMNL** or in TRMNL's hosted renderer. E-ink ghosting, real contrast and the device's own dithering are unverified.
- Mashup layouts are not implemented; if the plugin is placed in a mashup, those slots are empty until a later phase adds them.
- Emoji and scripts outside the framework fonts may render as fallback glyphs or boxes.
- Weekday and month names come from Liquid's `date` filter in English; TRMNL's `l_date` localization is not used.
- TRMNL's hosted Liquid is assumed to match trmnlp's (`escape`, `date`, `slice`, `modulo` are standard Liquid filters).
- The title bar's gray background is the framework's default and dithers on 1-bit screens; the footer text remains legible in the previews.

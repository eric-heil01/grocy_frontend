# Pantrybox TRMNL dashboard (Phase 8A3)

A full-screen [TRMNL](https://trmnl.com/) Private Plugin view for the **Original TRMNL** (800 × 480, 1-bit/2-bit e-ink). It shows tonight's dinner, grocery counts, low stock (count plus first two product names), the next three dinners, and when the snapshot was taken.

> **Status: Not yet installed in a real TRMNL account.**
> Nothing in this repository creates a TRMNL plugin, stores a webhook URL or API key, sends household data to TRMNL, or runs `trmnlp push`. All local previews, tests, and CI checks use synthetic fixtures only.

## Files

| Path | Purpose |
| --- | --- |
| `src/full.liquid` | The full-screen view (TRMNL framework 3.4 markup + hardened Liquid) |
| `src/settings.yml` | Plugin definition: `strategy: webhook`, framework pinned to `3.4.0`, initial `refresh_interval: 60` minutes. No `id`, URL, or secret |
| `.trmnlp.yml` | Local preview config. **Generated** — embeds the synthetic `normal` fixture as merge variables |
| `fixtures/*.json` | Synthetic payloads: `normal`, `empty`, `multiple_dinners`, `unavailable`, `partial`, `long_names` |
| `tests/plugin_spec.rb` | `trmnlp test` specs: every fixture on 1-bit (`og_png`) and 2-bit (`og_plus`) Original TRMNL screens, state checks, escaping, and malformed-payload fail-closed tests |
| `.gitignore` | Keeps `_build/` and `report/` (generated previews) out of Git |

Mashup views (`half_horizontal`, `half_vertical`, `quadrant`) are intentionally absent; see [Known limitations](#known-limitations).

### Fixtures come from the real projector

`backend/tests/trmnl_fixtures.py` builds fictional dashboards and runs them through `app.trmnl_projection`, so the fixtures always match the schema-version-1 contract. `backend/tests/test_trmnl_fixtures.py` fails if the committed fixtures or `.trmnlp.yml` drift. To regenerate after changing the projector or scenarios:

```sh
cd backend
.venv/Scripts/python tests/trmnl_fixtures.py   # POSIX: .venv/bin/python
```

## Verification instructions (synthetic data only)

Requires Docker Engine / Docker Desktop (running) and the official [`trmnl/trmnlp`](https://github.com/usetrmnl/trmnlp) image. Verified and pinned in CI to `trmnlp 0.34.1`:

```text
trmnl/trmnlp@sha256:11d5b54740daf399155d7c2dbbecc4085a021c818de5b677fcac5df2e60c6045
```

1. **Backend projection and fixture consistency checks** (from `backend/`):

   ```powershell
   .venv/Scripts/python -m unittest discover -s tests -p "test_trmnl*.py" -v
   ```

   On POSIX use `.venv/bin/python`.

2. **TRMNL lint, rendering tests, and preview generation** (from `trmnl/`):

   PowerShell:

   ```powershell
   $TRMNLP = "trmnl/trmnlp@sha256:11d5b54740daf399155d7c2dbbecc4085a021c818de5b677fcac5df2e60c6045"
   docker run --rm -p 127.0.0.1:4567:4567 -v "${PWD}:/plugin" $TRMNLP serve   # live preview: http://127.0.0.1:4567
   docker run --rm -v "${PWD}:/plugin:ro" $TRMNLP lint                        # framework/best-practice lint
   docker run --rm -v "${PWD}:/plugin" $TRMNLP test --report report           # all fixtures + defensive specs; open report/index.html
   docker run --rm -v "${PWD}:/plugin" $TRMNLP build --png                    # _build/full.png (1-bit, normal fixture)
   ```

   Git Bash on Windows needs `MSYS_NO_PATHCONV=1` and a Windows path, e.g. `MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/plugin:ro" "$TRMNLP" lint`. On macOS/Linux use `-v "$(pwd):/plugin"`; on Linux Engine the generated `_build/` and `report/` files may be owned by root. The `bin/trmnlp` wrapper and `.github/workflows/trmnl.yml` deploy workflow that `trmnlp init` scaffolds are deliberately **not** included.

   `serve` shows the `normal` fixture. To inspect another scenario interactively, temporarily paste that fixture's JSON over the `variables:` value in `.trmnlp.yml` (the backend fixture test will flag the edit until you regenerate). The HTML test report (`trmnl/report/index.html`) renders every tested scenario across both 1-bit (`og_png`) and 2-bit (`og_plus`) Original TRMNL modes.

   The preview loads TRMNL's framework stylesheet/scripts from `trmnl.com` and TRMNL's public device list; it sends no Pantrybox or household data.

3. **GitHub Actions CI**:
   `.github/workflows/ci.yml` includes a `trmnl` job that runs `test_trmnl_projection.py`, `test_trmnl_fixtures.py`, `trmnlp lint`, and `trmnlp test --report report` against the pinned `trmnl/trmnlp` digest using synthetic data only, and uploads `trmnl/report/` as the `trmnl-render-report` artifact on both passing and failing runs for visual review. It never pushes, deploys, or sends webhooks to TRMNL.

## Layout and supported scenarios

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
- **Groceries / Low stock** (secondary): large tabular numbers; low stock lists the count, first two product names, and “+ N more”.
- **Upcoming**: three equal columns; up to two dinners each, one line per name.
- **Footer**: the framework title bar, with the projection's `updated_at` shown as a 12-hour household-local time when valid.

### Supported fixture scenarios

| Fixture | What it exercises |
| --- | --- |
| `normal` | Typical household state: two dinners tonight, mixed upcoming days, 3 of 7 groceries, 3 low-stock items (two named + `+ 1 more`) |
| `empty` | Valid zero-data state: nothing planned tonight or upcoming, `0` groceries (“List is empty”), `0` low stock (“Nothing running low”) |
| `multiple_dinners` | Overflow counts (`+ 2 more`, `+ 1 more`), all groceries done (`0 to buy of 4 entries`), single low-stock product, and hidden free-text dinner notes (`Dinner note (hidden)`) |
| `unavailable` | Every section unavailable: “Dinner unavailable” and outlined **Unavailable** chips with no invented zeros |
| `partial` | Mixed availability: dinners available while groceries and low stock are unavailable |
| `long_names` | 32-character truncated names, wide characters (`W`/`M`), diacritics, large counts (`128`/`245`, `57`), and HTML-sensitive text (`<b>Mac & "Cheese"</b> <script>`) rendered literally |

### States (no reliance on color)

| Projection status | Tonight | Upcoming day | Groceries / Low stock |
| --- | --- | --- | --- |
| `planned` / `available` | Dinner names | Dinner names | Count + caption |
| `not_planned` / `empty` | “Nothing planned” headline | “Nothing planned” | `0` + “List is empty” / “Nothing running low” |
| `unavailable` | “Dinner unavailable” headline | Outlined **Unavailable** chip | Outlined **Unavailable** chip, no number |
| Malformed section fields (e.g. `available` with `null`/invalid counts, `planned` with no meals) | “Dinner unavailable” | Outlined **Unavailable** chip | Outlined **Unavailable** chip, no invented zero |
| Payload missing, missing top-level section, or `schema_version` ≠ 1 | “Waiting for Pantrybox data”, no timestamp | — | — |

### Defensive data handling and safety

- **Schema-v1 fail-closed validation:** both `backend/app/trmnl_projection.py` (`validate_trmnl_projection` / `serialize_trmnl_projection`) and `trmnl/src/full.liquid` validate section invariants before rendering or publishing.
- **No fabricated timestamps:** `updated_at` must be a valid timezone-aware ISO-8601 timestamp (`YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DDTHH:MM:SS±HH:MM`) with valid date/time ranges; otherwise the footer omits the “Updated …” timestamp completely.
- **No invented zeros:** missing, `null`, negative, non-integer, or contradictory grocery/low-stock counts when `status` claims `available` (or `empty`) render as **Unavailable**, preserving the distinction between truly empty (`0`) and unavailable.
- Liquid escapes each projected label. The projector limits names to 32 characters. Upcoming dinner titles also use `data-clamp="1"`, so a label that fits the payload can still end in an ellipsis on screen. The view limits tonight to three dinners and each upcoming day to two.
- Free-text dinner notes appear as `Dinner note (hidden)` by default. With `TRMNL_INCLUDE_DINNER_NOTES=true`, the view displays them as escaped text under the same layout limits.
- **Pixel alignment:** the upcoming row uses `gap--none` + `pr--16` so all three columns start on whole pixels on 1-bit screens.

## Refresh configuration (three distinct mechanisms)

`trmnl/src/settings.yml` sets `refresh_interval: 60` (60 minutes) as the initial preference. There is no hardcoded refresh restriction in Pantrybox; you can adjust the plugin's refresh interval at any time in the TRMNL web UI without editing code.

Three independent timers control how fresh the screen is:

| Mechanism | Controlled where | Planned initial setting | What it actually does |
| --- | --- | --- | --- |
| **1. Publisher frequency** | Ubuntu `systemd` timer (Phase 8B, opt-in) | Hourly (every 60 min) | Runs the one-shot Pantrybox publisher to read a fresh snapshot from local Grocy and `POST` `{"merge_variables": <projection>}` to TRMNL's webhook URL. Updates the `updated_at` timestamp. |
| **2. Plugin refresh interval** | TRMNL Private Plugin settings (`refresh_interval` in `settings.yml`, editable in TRMNL) | 60 minutes | How often TRMNL's servers re-render the plugin's bitmap image from the latest stored `merge_variables`. |
| **3. Device / playlist check-in frequency** | TRMNL Device & Playlist settings in your TRMNL account | Account/device preference | How often the physical Original TRMNL wakes up, fetches the next rendered screen from TRMNL, and updates the e-ink display (also subject to sleep schedules and playlist rotation). |

Because these run independently, a change in Grocy appears on the physical e-ink screen after the next publisher push, plugin render, and device check-in. The footer's `Updated …` timestamp always reflects when Pantrybox actually read Grocy (mechanism 1), never when TRMNL re-rendered or when the device woke up.

## Eventual Private Plugin import process (not yet performed)

Do **not** perform these steps until you are ready to connect your TRMNL account and have reviewed the Phase 8B publisher documentation:

1. Sign in to your TRMNL account and open **Plugins → Private Plugin**.
2. Create a new Private Plugin named **Pantrybox** with strategy **Webhook**:
   - Either import a zip archive containing `src/settings.yml` and `src/full.liquid` (without adding any `id` or secrets to Git), **or** paste `trmnl/src/full.liquid` into the plugin's **Full** markup editor and match the settings in `trmnl/src/settings.yml` (`framework_version: 3.4.0`, `refresh_interval: 60`, `no_screen_padding: no`, `dark_mode: no`).
3. Copy the Private Plugin **Webhook URL** that TRMNL generates. Keep it secret — never commit it to this repository or paste it into `settings.yml` or `.trmnlp.yml`.
4. Add the plugin to your TRMNL playlist and adjust plugin refresh / device check-in intervals as desired in TRMNL.
5. Configure the opt-in Phase 8B publisher on the Ubuntu server (see [docs/phase-8b-trmnl-publisher.md](../docs/phase-8b-trmnl-publisher.md)) when ready to begin live publishing.

## Known limitations

- Rendered by `trmnlp` (Firefox + the published TRMNL 3.4.0 framework) only; **not yet installed in a real TRMNL account or seen on a physical Original TRMNL**. Real e-ink contrast, ghosting, and device dithering remain for Phase 8C.
- Mashup layouts (`half_horizontal`, `half_vertical`, `quadrant`) are not implemented; if the plugin is placed in a mashup, those slots will be empty until a later phase adds them.
- Emoji and scripts outside the TRMNL framework fonts may render as fallback glyphs or boxes.
- Weekday and month names come from Liquid's `date` filter in English; TRMNL's `l_date` localization is not used.
- TRMNL's hosted Liquid engine is assumed to match `trmnlp`'s standard Liquid filters (`escape`, `date`, `slice`, `modulo`, `plus`, `minus`, `floor`, `append`).
- The title bar's gray background is the framework's default and dithers on 1-bit screens; the footer text remains legible in the generated previews.
- Accepted `trmnlp lint` rules in `.trmnlp.yml`: `webhook_url_shown` and `author_contact_method` (public-recipe rules; this is a Private Plugin) and `layouts_have_content` (mashup layouts out of scope).

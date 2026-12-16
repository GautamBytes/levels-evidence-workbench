# Levels Evidence Workbench

[Watch the 2:52 demo](https://drive.google.com/file/d/1EINyyn7y1KkmmguLJ5niOOYrbJAhISxn/view)

> **Independent Levels-inspired prototype.** Built with synthetic member data (`Elena Park`), locally generated synthetic lab PDFs, and a local SQLite WAL + MCP stdio server. Makes **zero** live Levels, Apple Health, or AI API calls and contains **zero** real health records. All analytical outputs are descriptive (non-diagnostic), and all Levels Pro clinician review actions are explicitly simulated.

## Overview

Three connected workflows built around one synthetic member’s data in React, TypeScript, Node.js (`v22+`), and built-in SQLite WAL (`node:sqlite`):

1. **Personal Experiment Review (Lead Demo)** — Pre-registered lunch-and-walk experiment protocol defined before showing results (`0–120 min` window, `2h Peak Delta` & `2h iAUC`, inspectable pair eligibility rules). Evaluates missing-data gaps at the **start boundary, between readings, and at the end boundary** of the comparison window (`≤15 min` ceiling) and enforces the **same-meal comparability rule** using structured `mealTemplateId` plus aggregated active split-meal composition (`50g ± 10g carbs`, `630 ± 120 kcal`):
   - **Mid-window & boundary sensor gaps:** Pair 2’s walk session appears to be a `-31 mg/dL` winner, but has a `40-minute` mid-window gap between the +25 and +65 minute readings. A start-of-window dropout whose first in-window reading arrives at `+25 min` (25-minute start-boundary gap, even with `20/25` samples present) is likewise excluded with its measured gap rendered on the chart and in the exclusion reason, withholding the verdict as **`Inconclusive`**.
   - **Same-meal comparability:** Matched split entries (`34g + 16g = 50g carbs`), post-merge logs, and label-only renames on a matched meal remain eligible, while off-protocol meals (e.g., `"Synthetic pizza and soda"`, `135g` carbs), material composition deltas, or unclassified records exclude the pair (`Excluded (meal)`) and recalculate the outcome.
   - **Route-specific Apple Health delay:** Simulating a repeat Pair 4 arriving through `Dexcom G6 via Apple Health` (~3-hour delay specific to that simulated route) marks the experiment **`Pending backfill`** until delayed readings arrive. Once delivery completes, the engine evaluates the readings that actually arrived and computes the observed paired difference, median, spread, sample count, and supporting sessions.
2. **Lab Result Reconciliation (Document Center → Simulated Clinician Review)** — Parses 6 real local synthetic PDFs stored in [`fixtures/pdfs/`](fixtures/pdfs/):
   - `01-quest-metabolic-acc08412-mgdl.pdf` (original `mg/dL` report, confirmed 11h fasting)
   - `02-portal-summary-acc08412-mmoll.pdf` (same accession `ACC-2026-08412` in `mmol/L` + `g/L`, explicit **Unknown** fasting status → collapsed into **1 trend point**, preserving original values, units, reference ranges, and citations)
   - `03-quest-amended-acc08412-mgdl.pdf` (Aug 18 authoritative amendment revising Glucose `94 → 106 mg/dL` and ApoB `108 → 118 mg/dL` → preserves both v1 & v2, updates the trend point, and marks the prepared Levels Pro clinician summary **`Needs re-review`**, hard-blocking publishing with `HTTP 409 STALE_CLINICIAN_SUMMARY` until re-reviewed)
   - `04-walkin-clinic-ambiguous-no-accession.pdf` (missing accession on same draw day → routed to **`Needs Review` Queue**)
   - `05-quest-older-amendment-aug17-100mgdl.pdf` (late-arriving older Aug 17 amendment with `100 mg/dL` → preserved with full provenance as `SUPERSEDED` while keeping the newer Aug 18 `106 mg/dL` report active)
   - `06-quest-undated-amendment-conflict.pdf` (conflicting amendment missing verified issuance chronology → routed to **`Needs Review`** rather than letting upload order override the active value)
   - Includes a deterministic **18-case labeled eval suite** covering unit conversions, duplicates, amendments (including chronology & ordering), ambiguous matches, and fasting context (`npm run evals`).
3. **AI Log Change Review (Real Local MCP Server + Separate Client)** — A standalone MCP stdio server ([`src/server/mcpStdio.ts`](src/server/mcpStdio.ts)) and independent MCP client ([`scripts/mcp-client-propose.mjs`](scripts/mcp-client-propose.mjs)) propose merging Elena’s two split Aug 21 lunch entries linked to **Experiment Pair 3** and the **Week of Aug 17–23 Summary**:
   - Displays exact before/after field diffs and downstream Experiment Pair 3 & Weekly Summary impact previews.
   - **Concurrent edit protection:** Editing `meal_aug21_a` in a second browser tab bumps its `recordVersion` (`v1 → v2`). Applying the stale preview is rejected (`HTTP 409 STALE_RECORD_VERSION`) inside a SQLite `BEGIN IMMEDIATE` transaction with **zero mutations**.
   - **Refresh, idempotent apply & cross-screen recalculation:** Refreshing the preview and applying once recalculates both Experiment Pair 3 (`+31 → +28 mg/dL` peak delta, `-9 → -12 mg/dL` paired diff) and the Weekly Summary (`11 → 10` active meals, `5,760 kcal`, `0` duplicate warnings). Retrying with the same `idempotencyKey` returns an idempotent replay with zero extra writes.
   - **Atomic nutrition-safe Undo with version-pinned conflict resolution:** Treats the merged pair as one logical merge in a single SQLite transaction. A note-only edit after merge reverses merge-owned nutrition & timestamp fields and restores `meal_aug21_b` while preserving the later note (weekly calories stay `5,760 kcal`, never double-counted to `5,950 kcal`). A conflicting nutrition edit after merge blocks Undo (`HTTP 409 UNDO_CONFLICT`), keeps `meal_aug21_b` merged with zero double-counting, and binds member conflict resolutions (`Keep Merged Record & Manual Edit` or `Discard Nutrition Edit & Restore Split Logs`) to the exact reviewed `conflictHash` and record versions — rejecting stale resolutions (`HTTP 409 STALE_UNDO_CONFLICT`) with zero mutations if another context edits the meal while the conflict screen is open, and preserving unrelated title and note edits on confirmed restore.

## Visual & Typography Choices

- **Palette:** Verified from Levels’ public pages (`#FFFFFF` canvas, `#F5F7F7` secondary surface, `#131413` primary text & dark chart panel, `#585A59` secondary text, `#1D7D6C` primary accent, `#DAF6F1` pale mint highlights, `#31D0B4` dark-panel chart emphasis).
- **Typography fallback:** Levels uses the proprietary typeface **TT Hoves**. Because no licensed copy of TT Hoves is available for this independent prototype, **Geist Sans** and **Geist Mono** (`@fontsource/geist-sans`, `@fontsource/geist-mono`, SIL Open Font License 1.1) are bundled locally with zero remote font requests and tabular numerals (`font-variant-numeric: tabular-nums`) on all dates and measurements. License text is included in [`docs/licenses/GEIST-OFL-1.1.txt`](docs/licenses/GEIST-OFL-1.1.txt).

## Quick Start (Local)

Requires Node.js `v22.14+` (uses built-in `node:sqlite`).

```bash
npm install
npm run generate:pdfs
npm run build
npm start
```

Open `http://127.0.0.1:4192` in your browser.

### Disposable Database Path & Deterministic Reset

Point the server or MCP stdio client at any disposable SQLite WAL file via `LEVELS_WORKBENCH_DB`:

```bash
LEVELS_WORKBENCH_DB=/tmp/levels-demo.sqlite npm start
```

Click **Reset demo** in the top bar (or `POST /api/reset`) at any time to restore the exact initial baseline across all three screens.

## Verification Commands

```bash
# 1. Static typecheck (client + server)
npm run typecheck

# 2. Regression test suite (17 tests covering all signature failures, boundary gaps, same-meal rules, amendment chronology, atomic/stale Undo, PDF parsing & 18 evals)
npm test

# 3. Standalone labeled lab reconciliation eval suite (18 cases across 5 categories)
npm run evals

# 4. Production build (bundled local Geist fonts + Express server + MCP stdio server)
npm run build

# 5. Independent local MCP stdio client verification against disposable SQLite DB
npm run verify:mcp

# 6. Headless Chromium end-to-end rehearsal (including 2-tab concurrent edit) + 1440/768/390px audit + screenshots
# Uses macOS Google Chrome by default, or pass CHROME_BIN for another Chrome/Chromium installation:
node scripts/verify-chromium.mjs
CHROME_BIN="/path/to/chrome-or-chromium" node scripts/verify-chromium.mjs
```

## Local Screenshots

Captured against the local production build in headless Chromium:

- [`docs/screenshots/1-experiment-review-sensor-gap.png`](docs/screenshots/1-experiment-review-sensor-gap.png) — Screen 1 (`Inconclusive`, Pair 2 mid-window sensor gap excluded)
- [`docs/screenshots/1b-experiment-pending-backfill.png`](docs/screenshots/1b-experiment-pending-backfill.png) — Screen 1 (`Pending backfill`, Dexcom G6 via Apple Health ~3h simulated delay)
- [`docs/screenshots/1c-experiment-start-boundary-gap.png`](docs/screenshots/1c-experiment-start-boundary-gap.png) — Screen 1 (`Start gap (0m..+25m · 25m)`, Pair 4 start-of-window gap excluded)
- [`docs/screenshots/1d-experiment-meal-mismatch.png`](docs/screenshots/1d-experiment-meal-mismatch.png) — Screen 1 (`Excluded (meal)`, off-protocol `"Synthetic pizza and soda"` excluded from results)
- [`docs/screenshots/2-lab-reconciliation-stale-review.png`](docs/screenshots/2-lab-reconciliation-stale-review.png) — Screen 2 (Deduplicated `mmol/L` copy, Aug 18 amendment active, late older Aug 17 archived, undated conflict in `Needs Review`, `409` stale clinician block)
- [`docs/screenshots/3-ai-log-change-review-stale-conflict.png`](docs/screenshots/3-ai-log-change-review-stale-conflict.png) — Screen 3 (Independent MCP stdio proposal, 2nd-tab concurrent edit `409 STALE_RECORD_VERSION` block)
- [`docs/screenshots/3b-ai-log-change-review-undo-conflict.png`](docs/screenshots/3b-ai-log-change-review-undo-conflict.png) — Screen 3 (Conflicting nutrition edit `409 UNDO_CONFLICT` with split record kept merged & member resolution controls)
- [`docs/screenshots/3c-stale-undo-conflict-blocked.png`](docs/screenshots/3c-stale-undo-conflict-blocked.png) — Screen 3 (Two-context stale Undo resolution `409 STALE_UNDO_CONFLICT` refreshing to `75g` & preserving new title)
- [`docs/screenshots/mobile-390px-experiment.png`](docs/screenshots/mobile-390px-experiment.png) — Mobile `390px` responsive reflow check

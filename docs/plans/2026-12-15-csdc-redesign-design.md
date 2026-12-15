# CSDC Website Frontend Redesign & Audit Fix Design

- **Date**: 2026-12-15
- **Project**: Community Simulated Drift Competition (CSDC) Official Static Website (`csdc-website`)
- **Design Paradigm**: **Fused Final Design** — `TasteSkill 2.5.1 (design-taste-frontend, site-kind: gaming)` architectural restraint × Pure-SVG CSDC Logo choreography × Restrained Night-Drift broadcast craft.
- **Target Scope**: All 17 HTML pages, 17 stylesheets (`tokens.css` + refactored/extracted modules), 27 JS modules (zero-build static MPA deployed directly to GitHub Pages via `.github/workflows/static.yml`), and brand/sponsor media assets.

---

## 1. Logo Analysis & Brand Visual Foundation

Based on pixel-level vector topology analysis of `assets/readme/csdc-logo.png` (`10639×5984` RGBA):

- **Normalized Trimmed ViewBox**: `0 0 1073 463` (aspect ratio `2.317:1`).
- **Official Accent**: `#FFDE00` (sampled verbatim from the 5 stars).
- **Forward Kinetic Slant**: Exact `12.0°` italic slant across left and right edges.
- **Wordmark & Chassis Topology**:
  - `Main 1` (`C-S-D` interlocked single-stroke chassis, `bbox=(17,133)-(704,333)`).
  - `Main 2` (detached right `C`, `bbox=(697,133)-(933,333)`).
  - `Subtitle` (4 independent word paths `COMMUNITY`, `SIMULATED`, `DRIFT`, `COMPETITION`, `x=50..872, y=354..374`).
- **5 Perspective Stars (`#FFDE00`)**:
  - Star 1: `116×103`, centroid `(806.0, 48.2)`, parallax depth `0.78`
  - Star 2: `126×116`, centroid `(993.6, 83.6)`, parallax depth `1.00` (foreground hero star)
  - Star 3: `64×115`, centroid `(1034.3, 261.5)`, parallax depth `0.65` (laterally foreshortened)
  - Star 4: `96×74`, centroid `(971.5, 398.9)`, parallax depth `0.50`
  - Star 5: `56×21`, centroid `(860.6, 444.9)`, parallax depth `0.28` (distant tail)

---

## 2. Design System Tokens (`css/tokens.css`)

- **Palette (90–95% Neutral + Surgical `#FFDE00`)**:
  - Grounds: `--bg: #0A0B0E` (canvas), `--surface: #12141A` (`.ground-surface`), `--panel: #171A22`, `--inverse: #050608` (`.ground-inverse` closing footer), `--input: #08090C`.
  - Ink & Hairlines: `--ink: #F4F5F7`, `--muted: #9BA1AE`, `--subtle: #7A8090`, `--line: rgba(244, 245, 247, 0.12)`, `--line-strong: rgba(244, 245, 247, 0.22)`.
  - Primary Accent: `--accent: #FFDE00`, `--accent-hover: #FFE84D`, `--accent-ink: #0A0B0E` (`14.9:1` AAA contrast — never pair `#FFDE00` fill with white ink).
  - Semantic Status Only: `--ok: #22C55E`, `--warn: #F59E0B`, `--danger: #EF4444`. Zero decorative legacy reds remain.
- **Typography & Zero Render-Blocking Font Imports**:
  - Removed Google Fonts `@import`; domestic CJK-first sans stack `"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif` + tabular monospace for rounds, dates, car numbers, and scores.
  - Display headings at calm `weight 500`–`600` (`letter-spacing: -0.025em` to `-0.03em`), strictly `h1 > h2 > h3 >= body`.
- **12-Column Equal-Edge Grid & Fixed Opaque Navigation**:
  - `.wrap { width: min(100% - 2 * var(--gut), 1280px); margin-inline: auto; }` (`--gut: 32px` desktop, `20px` tablet/mobile, `16px` narrow mobile).
  - `.site-header`: fixed opaque `72px` desktop / `56px` mobile (`background: var(--bg)`, no `backdrop-filter`, `1px solid var(--line)` bottom rule), pure-SVG Logo left (`30px` height with `.brand-logo-stars` hover scale `1.08`), clean dropdown links center (`1px` underline hover, `2px` `#FFDE00` active indicator), `44px` `#FFDE00`/`#0A0B0E` auth CTA right.

---

## 3. Page Architecture & Signature Fused Moments

1. **Homepage (`index.html` — 5 Screens)**:
   - **Screen 1 (Hero `split 5/7`)**: Word-mask H1 (`CSDC 神力科莎漂移锦标赛`), real hard facts (`始于 2022 · 91 位认证车手 · 2026 S3 共 5 站`), `44px` primary/secondary buttons (`分站报名 →`, `查看 2026 赛程`). Right `.fused-hero-frame` displays the restrained 3D perspective horizon grid (`opacity: 0.45`), full pure-SVG CSDC Logo laser ignition (`#FFDE00` stroke trace → white fill + clipped diagonal sheen → 4-word subtitle slide → 5-star comet & staggered pop), ambient 3D mouse depth parallax across Star 1–5 (nested `<g class="star-px">` + `<g class="star-anim">`), opaque next-round status card, and `32px` pause/play disc (`#pause-disc`).
   - **Screen 2 (`2026 S3 赛程`)**: Ruled `.rows` ledger built dynamically from `js/data.js`, featuring inline `排位赛`/`追走赛` switcher on the active/upcoming round.
   - **Screen 3 (`参赛流程与车检规则`)**: Interactive 4-step `pinned-chapters` 6/6 split covering Account & Driver → Season Number → Event Registration → 7-Field Vehicle Inspection.
   - **Screen 4 (`最新公告与现役阵容`)**: Asymmetric editorial news (`span-7` pinned lead + `span-5` side rows), 4-column `12°` slanted accent driver tiles (`#number`), and compact sponsor strip.
   - **Screen 5 (Closing CTA & `.ground-inverse` Footer)**: `加入 2026 S3 赛季` + pure-SVG footer logo + 3 link columns + unified copyright year (`© 2022–<span class="year"></span>`).
2. **All 16 Subpages**:
   - **Public**: `schedule.html`, `drivers.html`, `top10.html` (extracted `css/top10.css` + `js/top10-page.js` with architectural tiered 2–1–3 podium & `<details>` equipment telemetry), `resources.html` (dark-theme `.resource-keywords span` pills), `news.html`, `sponsors.html` (compressed RGBA PNGs, clean dark-mode cards), `history.html` (`css/history.css`), `organization.html` (`css/organization.css`).
   - **Auth, Driver & Admin**: `login.html`, `register.html`, `forgot-password.html`, `reset-password.html`, `account.html`, `registration.html`, `inspection.html`, `admin.html` — all preserving 100% of existing DOM IDs, Supabase RPCs, table queries, and tab delegation hooks.

---

## 4. Supabase Consolidation & Audit Fixes Implemented

1. **Supabase Singleton (`js/supabase-config.js`)**: Added `window.getCSDCSupabaseClient()` cached on `window.__csdcSupabaseClient`; updated all consumer modules (`auth`, `account-v2`, `admin`, `season-admin`, `inspection-admin`, `force-delete-admin`, `registration`, `inspection`, `season-number`, `password-recovery`, `top10-identity-claim`, `top10-page`) to eliminate multiple `GoTrueClient` warnings.
2. **`js/admin.js` Button Tuple Kind Fix**: Fixed lines 52, 53, 55, 56, 92, 124, and 161 where `'primary'`/`'danger'` were passed as the 4th argument to `confirmRun`/`reasonRun` instead of the 3rd element of `[label, action, kind]`.
3. **Footer Year Bug**: Fixed `<span class="2022"></span>` → `<span class="year"></span>` across `index`, `drivers`, `schedule`, `news`, `sponsors`, and populated `.year` via `js/site-nav.js` on all 17 pages.
4. **Unclosed `<p>` Tags**: Closed `<p>` in `index.html` hero copy and `history.html` 2026 milestone card.
5. **Nickname Length Parity**: Unified `register.html` (`maxlength="30"`) and `js/auth.js` (`2–30` character check) with `account-v2.js` and `admin.js`.
6. **Outdated Copy & Dead Menu Code Cleanup**: Updated `account.html` registration status copy and `js/top10-identity-claim.js:77`; removed obsolete `<nav>` blocks and duplicate `.menu-toggle` listeners (`history`, `organization`, `resources.js`).
7. **Asset & Readability Upgrades**: Compressed oversized `assets/sponsors/*.png` images in place preserving exact filenames; formatted previously single-line minified HTML/CSS/JS files cleanly.

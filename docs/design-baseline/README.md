# Kanna design baseline before Qoder

## Provenance and limits

- Audit date: **2026-12-02**. Source-only inspection of a new public HTTPS clone at `/Users/minhnc/Desktop/kanna`; target did not previously exist. Initial worktree clean.
- Branch: `main`, tracking `origin/main`. Revision: **`6854d6f432b4fb6b293db131786cff6b85be545b`**. Commit date: `2026-12-01T17:04:39-05:00`; subject: `Hover cards: let go when the pointer stops aiming`.
- `origin` fetch/push: `https://github.com/minhncdev/kanna`; `upstream` fetch/push: `https://github.com/jakemor/kanna`. Upstream added locally, not fetched; no remote replaced.
- Cloned `package.json:4` declares `0.89.1`. Installed Kanna was separately reported as `0.89.1`; live app exact version and deployed revision are **UNVERIFIED**. Matching version text or styling does not prove matching code. Screenshots may represent a different build from this clone.
- No `AGENTS.md` or `.codegraph/` found in clone; repository guidance read in `CLAUDE.md`. No product changes, provider implementation, dependency installation, build/test execution, server start/restart, global/running-app config edits, commit or push performed by this audit.
- Existing source is authoritative for implementation. Measurements below are separately attributed live evidence, not source-derived guarantees or independent screenshot verification by this auditor. Do not introduce a new token layer or redesign to reconcile them.

## Live control evidence

Captured `https://kanna.minhlab.space` on 2026-12-02, empty new-chat controls, **no prompt sent**. Original dark theme, viewport and `/` URL restored. Light previews temporarily changed root to `.light`; they did not test saved theme settings. Mobile used CDP emulation, not a physical device. DPR 2 in both viewports.

Five PNGs and computed-style measurements are saved in [evidence/](evidence/). [SHA256SUMS](evidence/SHA256SUMS) pins all six artifacts; verify with `cd docs/design-baseline/evidence && shasum -a 256 -c SHA256SUMS`.

| Files | Original viewport (CSS px) | Final control-only crop (CSS px) | PNG size |
| --- | --- | --- | --- |
| `desktop-dark-composer.png`, `desktop-dark-provider-picker.png`, `desktop-light-provider-picker.png` | 1728 x 958 | x=280, y=680, width=1448, height=278 | 2896 x 556 |
| `mobile-dark-provider-picker.png`, `mobile-light-provider-picker.png` | 390 x 844 | x=0, y=560, width=390, height=284 | 780 x 568 |
| `computed-styles.json` | Desktop/mobile, light/dark | DOM measurements and capture/restoration provenance | Not an image |

These are **visual control baselines, not full-page/layout screenshots**. Final crops exclude chat lists, sidebar and history; no secrets or transcript bodies captured. Broader layout rules in this document come from source, not these crops.

Values read from supplied `computed-styles.json` (keys `desktop-dark`, `desktop-light`, `mobile-dark`, `mobile-light`):

- Body: `Body, sans-serif`, 16px/24px, weight 400. Popover (`dialog` measurement key, not the shared modal): 288px wide, 12px radius, zero padding, background and border from theme, `shadow-lg`. Captured height 165px is specific to visible rows, not fixed design height.
- Five icon segments in one strip; tab type 14px/20px, weight 400, padding `4px 10px`, radius 4px, transition 150ms. Live order: Claude Code, Codex, Grok Build, Pi, Cursor (Sign In); signed-out sorting explains the difference from catalog order.
- Mobile composer: 366 x 90px at x=12, y=730; radius 24px, padding 6px, gap `2px 4px`. Textarea: 16px/24px; padding `6px 10px 8px`; provider/model chip below textarea. These dimensions describe this empty capture, not all content states.
- Desktop textarea: 16px/24px; padding `16px 8px 16px 3px`. Desktop JSON `composer` selects an inner capsule with transparent background/radius 0, **not** the outer rounded composer; do not use it to remove the outer surface.
- Live body background/foreground/border: light `rgb(255, 255, 255)` / `rgb(9, 9, 11)` / `rgb(224, 229, 235)`; dark `rgb(32, 33, 34)` / `rgb(250, 250, 250)` / `rgb(58, 59, 61)`. Dark mobile composer card: `rgb(39, 40, 42)`.

Hover, keyboard focus, disabled/loading transitions, modal behavior, saved theme persistence, real-device keyboard/safe-area behavior and full settings screens were not visually verified by this audit or established by the supplied capture descriptions.

## Source styling entrypoints

`src/main.tsx:4` imports Bricolage; `src/main.tsx:8` imports `src/index.css`. That CSS imports Tailwind at `src/index.css:1`, defines `.dark` variant at `src/index.css:2`, raw theme variables at `src/index.css:61` and CSS theme mappings at `src/index.css:182`. PostCSS uses `@tailwindcss/postcss` (`postcss.config.js:3`). The lock pins Tailwind **4.2.1** (`bun.lock:1287`), despite the package range `^4.1.18`.

`tailwind.config.js` also contains legacy HSL mappings/radii, but no `@config` reference was found. Do not treat its `hsl(var(--destructive))` mapping as authoritative: active CSS maps destructive directly to its color value (`src/index.css:193`). Likewise, normal role tokens store HSL channels, while logo/success/info use full OKLCH colors. Do not blindly wrap every variable in `hsl()`.

`cn` merges overrides with `clsx` and `tailwind-merge` (`src/client/lib/utils.ts:4`); read caller classes as well as primitive defaults.

### Light/dark role tokens

Exact raw values; channel triples resolve through `hsl()` in the CSS mappings. Light definitions start `src/index.css:63`; dark overrides start `src/index.css:122`. Unchanged dark values inherit root.

| Variable | Light | Dark |
| --- | --- | --- |
| `--background` | `0 0% 100%` | `223 4% 13%` |
| `--foreground` | `240 10% 3.9%` | `0 0% 98%` |
| `--card` | `0 0% 100%` | `231 4% 16%` |
| `--card-foreground` | `240 10% 3.9%` | `0 0% 98%` |
| `--popover` | `0 0% 100%` | `223 4% 13%` |
| `--popover-foreground` | `240 10% 3.9%` | `0 0% 98%` |
| `--primary` | `222 47% 11%` | `0 0% 98%` |
| `--primary-foreground` | `0 0% 98%` | `240 2% 10%` |
| `--secondary` | `240 4.8% 95.9%` | `240 2% 19%` |
| `--secondary-foreground` | `240 5.9% 10%` | `0 0% 98%` |
| `--muted` | `210 20% 97%` | `223 4% 18.5%` |
| `--muted-foreground` | `215 16% 47%` | `240 2.5% 64.9%` |
| `--accent` | `240 4.8% 95.9%` | `240 2% 19%` |
| `--accent-foreground` | `240 5.9% 10%` | `0 0% 98%` |
| `--destructive` | `var(--logo)` | `var(--logo)` |
| `--destructive-foreground` | `0 0% 98%` | `var(--background)` |
| `--border` | `214 20% 90%` | `220 2.5% 23.5%` |
| `--input` | `240 5.9% 90%` | `240 4% 19%` |
| `--ring` | `240 5.9% 10%` | `240 4.9% 83.9%` |
| `--muted-icon` | `240 2% 79%` | `240 5% 48%` |
| `--logo` | `oklch(71.2% 0.194 13.428)` | Same |
| `--success` | `oklch(69.6% 0.17 162.48)` | `oklch(76.5% 0.177 163.223)` |
| `--info` | `oklch(68.5% 0.169 237.323)` | `oklch(74.6% 0.16 232.661)` |
| `--section-title` | `oklch(44.6% 0.043 257.281)` | `var(--color-slate-300)` |

Other existing variables, not new provider branding:

- `--surface` is a local container override; `surface` utility resolves `var(--surface, var(--color-background))` (`src/index.css:178`). Composer dock gradients must follow this, not hardcode page background.
- `--jump-flash` is `rgb(255 186 99 / 0.25)`; border `rgb(255 186 99 / 0.4)` in both themes (`src/index.css:99`).
- Root `--chart-1` through `--chart-5`: `24.6 95% 53.1%`, `160 60% 45%`, `221 83% 53%`, `280 65% 60%`, `340 75% 55%` (`src/index.css:84`).
- `--viz-red/green/blue` alias logo/success/info. Yellow/orange/purple/pink/teal light: `#efb100`, `#ff9900`, `#615fff`, `#f6339a`, `#00bba7`; dark: `#fdc700`, `#ffb86a`, `#a3a0ff`, `#fb64b6`, `#00d5be` (`src/index.css:109`, `src/index.css:156`).
- Dark overrides slate colors to low-chroma OKLCH (`src/index.css:142`): 50 `98.5% 0.001 247.839`; 100 `96.7% 0.0013 264.542`; 200 `92.8% 0.0026 264.531`; 300 `87.2% 0.004 258.338`; 400 `70.7% 0.01 261.325`; 500 `55.1% 0.012 264.364`; 600 `44.6% 0.013 256.802`; 700 `37.3% 0.015 259.733`; 800 `27.8% 0.0145 256.848`; 900 `21% 0.015 264.665`; 950 `13% 0.012 261.692`. Each triple is wrapped in `oklch(...)` in source.

### Type, spacing, shape and elevation

Dependency-derived utility values below were checked against the pinned upstream Tailwind 4.2.1 `packages/tailwindcss/theme.css` source, without installing dependencies. Reference: `https://raw.githubusercontent.com/tailwindlabs/tailwindcss/v4.2.1/packages/tailwindcss/theme.css` (spacing line 325; breakpoints 327; containers 333; type 347; radii 397; shadows 406; transitions 492). These are dependency defaults used by cloned classes, not a new Kanna token system. Pixel equivalents assume 1rem=16px, consistent with supplied live measurements; no local compiled CSS inspected.

- Body is local `"Body", sans-serif`; four bundled WOFF2 faces: 400 regular/italic, 500 medium, 600 semibold (`src/index.css:32`). Do not rename to an assumed commercial font. Logo uses Bricolage Grotesque Variable/Bricolage Grotesque, weight 800 (`src/index.css:513`). `code, pre` request `"Roboto Mono", monospace` (`src/index.css:607`); no Roboto Mono face declared there. This does not override Tailwind `font-mono` utilities everywhere.
- Common type: `text-xs` 12/16px, `text-sm` 14/20px, `text-base` 16/24px, `text-lg` 18/28px. Settings descriptions explicitly 13px/20px; badges 11px; settings sidebar heading 22px/800 with -0.5px tracking (`src/client/app/settings/shared.tsx:372`, `src/client/app/settings/shared.tsx:228`, `src/client/app/SettingsPage.tsx:76`). Base form controls set 16px to avoid iOS zoom; component utilities can override (`src/index.css:518`).
- Spacing multiplier: `--spacing: 0.25rem`. Existing classes use 1=4px, 1.5=6px, 2=8px, 2.5=10px, 3=12px, 3.5=14px, 4=16px, 6=24px, 8=32px. Preserve deliberate exceptions: 3px segmented inset, 17px settings heading inset, 3px desktop textarea inset; do not normalize them (`src/client/components/ui/segmented-control.tsx:75`, `src/client/app/settings/shared.tsx:130`, `src/client/components/chat-ui/ChatInput.tsx:69`).
- Root `--radius: 0.5rem`; CSS maps lg=8px, md=6px, sm=4px (`src/index.css:82`, `src/index.css:215`). Other utility shapes remain Tailwind defaults: xs=2px, xl=12px, 2xl=16px, full=pill. Explicit composer shapes: 24px stacked, 29px desktop row; provider segment button explicitly 4px (`src/client/components/chat-ui/ChatInput.tsx:1625`, `src/client/components/ui/segmented-control.tsx:111`).
- Shadows use native utilities, not app shadow tokens. `shadow-md`: `0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)`; `shadow-lg`: `0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)`; `shadow-xl`: `0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)`. Popovers/context menus use lg, selects md, dialogs xl; composer has no added drop shadow. Live popover measurement agrees with lg.

## Reusable components and states

All paths in this table are relative to `src/client/components/`.

| Entrypoint | Existing contract / states to preserve |
| --- | --- |
| `ui/button.tsx:5` | `Button`, `buttonVariants`; default primary, juicy logo, destructive, outline, secondary, ghost, link, none. Default 40px high with 16px horizontal padding; sm 36px/12px; lg 44px/32px; icon 36px square, icon-sm 22px square. Standard sizes are pills except icon-sm (6px radius). Hover primary /90; ghost accent (dark card), border appears; disabled pointer-events none with variant-specific color dimming, not one universal opacity. Preserve existing `border-inpu` typo as an audit observation, not an endorsed token. |
| `ui/input.tsx:4`, `ui/textarea.tsx:4` | `Input`: full width, 8px radius, border, background, padding 12px x 8px, 14px text; `Textarea`: 10px x 8px. Muted placeholder, disabled cursor-not-allowed/opacity .5. Composer overrides border, radius, font size and padding. |
| `ui/popover.tsx:13` | `Popover/PopoverTrigger/PopoverAnchor/PopoverContent`, Radix portal; default center alignment, 4px offset, z50, 288px width, 12px radius, border, background, 16px padding, lg shadow and `floating-surface`. Close requests chat-input focus restoration. Harness overrides padding to zero and aligns top/start. |
| `ui/select.tsx:10` | Radix `Select`, trigger/value/content/items. Trigger 36px, border, background, radius 8px, padding 12px x 8px; disabled .5. Content max-height 384px, min-width 128px, radius 8px, md shadow, 4px viewport inset; focused item accent, selected item right-hand Check, disabled .5. |
| `ui/context-menu.tsx:31` | Radix portal, min-width 170px, 12px radius, 4px inset, lg shadow. Items 12px/500, gap 10px, padding 12px x 8px, radius 8px, muted hover/focus, disabled .5. Separator 1px border color. |
| `ui/dialog.tsx:12` | Shared centered modal, backdrop black/50, z50; width full with sm/md/lg caps 384/448/512px, radius 12px, border, xl shadow, max-height 85vh and scrollable body. Header padding 16px, title 18px/500; footer padding 8px, gap 8px, top border. Close X 16px with screen-reader label; restores chat focus. `ui/app-dialog.tsx:66` composes existing confirm/prompt/alert patterns. |
| `ui/command.tsx:28` | Command palette differs intentionally: no dimming overlay; top 16%, width `calc(100% - 2rem)`, cap 576px, radius 12px, 2xl shadow. Items selected muted, disabled .5; desktop 14px with 8px padding, max-md 16px with 10px padding (`ui/command.tsx:157`). |
| `ui/segmented-control.tsx:31` | `SegmentedControl` sm 14px, padding 10px x 4px; md 12px x 6px. Plain variant removes track/outline, uses 3px vertical inset and muted 6px-radius sliding indicator. Button radius 4px; selected slate-900/dark slate-200, unselected slate-800/dark muted, hover foreground; disabled .5. Selection exposed with `aria-pressed`, not radio roles. Indicator moves left/width over 200ms. |
| `ui/tooltip.tsx:32`, `ui/switch.tsx:15` | Tooltip radius 6px, card fill, border, padding 12px x 6px, 12px text; `StillTooltips` omits motion. Switch track 40x24px, thumb 20px white, checked logo, off slate-300/dark white/15, disabled .5; role switch/aria-checked, glide 350ms and press stretch 150ms, reduced-motion thumb still. |

### Motion and focus caveats

- Snappy curve `cubic-bezier(0.23, 1, 0.32, 1)`; glide `cubic-bezier(0.32, 0.72, 0, 1)` (`src/index.css:209`). Floating surfaces grow from .97 over 150ms, delayed tooltips 125ms, exit fade 100ms; reduced motion removes grow but retains fade (`src/index.css:367`). Dialog entrance .96/250ms with matching backdrop fade; close instant (`src/index.css:1194`). Do not add provider-specific transitions.
- **Existing accessibility gap:** global button focus/focus-visible/active rule force-removes outline, box-shadow and ring shadows with `!important` (`src/index.css:543`), despite primitive ring classes. Settings accessories deliberately underline focus and brighten foreground (`src/client/app/settings/shared.tsx:24`), which is not removed by that rule. Do not claim visible focus rings from class names alone; keyboard acceptance remains required. This baseline does not fix or approve missing focus indication.
- Input primitive has `outline-none` without its own focus ring. Composer removes outline/border/shadow. Root viewport also disables user scaling (`index.html:5`). Record these existing limitations; do not replicate them in newly introduced custom controls or silently bundle accessibility refactors into provider work.

## Provider, model, New Chat and settings composition

### Provider identity and shared UI

- Five provider IDs: `claude`, `codex`, `cursor`, `grok`, `pi` (`src/shared/types.ts:8`); static catalog `PROVIDERS` starts `src/shared/types.ts:658`. Display names: Claude Code, Codex, Cursor, Grok Build, Pi. `ProviderCatalogEntry` declares label/models/efforts and plan capabilities (`src/shared/types.ts:599`); runtime catalogs can differ from cold-start models. Do not freeze model names from screenshots.
- `PROVIDER_ICONS` is the typed shared map (`src/client/components/provider-icons.tsx:117`). SVGs use `fill="currentColor"`, `aria-hidden`, `shrink-0` and caller sizes (`src/client/components/provider-icons.tsx:7`). UI utility icons use Lucide (`src/client/components/chat-ui/ChatInput.tsx:2`). No provider-colored tiles, gradients or separate logo asset framework. `AUTH_SERVICE_ICONS` is separate (`src/client/components/provider-icons.tsx:125`); agent providers and auth services are not interchangeable (Pi is not its own entry there).
- Reuse map across composer, settings, command palette, thread rows, system messages, usage and skills; do not create a Qoder-only picker. Examples: `src/client/components/chat-ui/ThreadRowContent.tsx:128`, `src/client/components/messages/SystemMessage.tsx:226`, `src/client/components/command-palette/CommandPalette.tsx:1083`, `src/client/app/settings/UsageSection.tsx:228`, `src/client/app/settings/SkillsSection.tsx:39`.

### Composer harness and model menu

- `ComposerHarnessMenu` (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:354`) is the current composer picker, **not** the older vertical provider-list variant. Trigger: 16px foreground provider mark, pill hit area, gap 6px, 14px label, hover/open muted/50, disabled .7; icon-only on one-line desktop, model/effort text on phone or stacked desktop (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:395`). Text shrinks effort before model.
- Menu is top/start `w-72` (288px), zero padding (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:428`). `HarnessMenuBody` sorts signed-in providers first, stable within each group (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:224`). One `SegmentedControl size="sm" variant="plain"`, full width, equal-flex options; strip padding 4px, bottom border /60, icons 16px, hidden accessible names and tooltips. Signed-out unselected icon opacity .4 and name includes Sign In. ArrowLeft/ArrowRight wrap selection and move focus (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:237`).
- Rows: Model, optional Effort, optional Mode, optional Fast Mode switch, then optional context meter; use shared `SettingsRow`/`SettingsSelect`, dividers /60 and whole-row hover muted/50 (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:93`, `src/client/components/chat-ui/ComposerHarnessMenu.tsx:288`). Availability comes from `deriveComposerOptionControls` (`src/client/lib/composer.ts:239`), which contains provider-specific branches; a sixth provider is not automatically correct merely because its catalog exists.
- Context warning starts at 90%; 8px logo dot at top-right; staged switch gets 8px amber-500 dot (top-left if context dot present), plus amber notice. Mark itself stays foreground (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:29`, `src/client/components/chat-ui/ComposerHarnessMenu.tsx:129`, `src/client/components/chat-ui/ComposerHarnessMenu.tsx:281`). Footer: 12px muted text and 16px logo-colored ring (`src/client/components/chat-ui/ComposerHarnessMenu.tsx:339`).
- Settings still uses `ChatPreferenceControls` (`src/client/components/chat-ui/ChatPreferenceControls.tsx:312`): `InputPopover` width 256px, zero padding, list max-height 320px, divider /60 (`src/client/components/chat-ui/ChatPreferenceControls.tsx:109`). `PopoverMenuItem` has 12px x 8px padding, selected muted, hover muted/50, disabled .4 (`src/client/components/chat-ui/ChatPreferenceControls.tsx:28`). Its `ModelPickerList` filters only when more than 12 models, with sticky search and empty-result copy (`src/client/components/chat-ui/ChatPreferenceControls.tsx:130`). Composer instead uses Radix Select items; do not conflate the two picker contracts.

### New Chat and composer surface

- New Chat sidebar row uses SquarePen 16px, quiet muted text, no persistent visible box, 8px-radius full-width target; desktop type 14px/padding 8px x 6px, mobile type 16px/padding 8px; hover lifts text (`src/client/app/KannaSidebar.tsx:1203`). Project context controls create/compose behavior; no extra provider wizard needed. Context-menu New Chat reuses `ContextMenuItem` (`src/client/components/chat-ui/sidebar/Menus.tsx:309`).
- `ChatInputDock` passes current provider/catalog into `ChatInput`, disables input without a selected project and paints a surface-aware gradient (`src/client/app/ChatPage/ChatInputDock.tsx:64`). `ChatInput` constants define border/background, dark card fill, transparent 16px textarea, no field border/shadow, max-height 200px (`src/client/components/chat-ui/ChatInput.tsx:62`). Wrapper max-width 840px, horizontal padding 12px and bottom padding 24px, standalone 20px/32px (`src/client/components/chat-ui/ChatInput.tsx:1440`).
- Desktop row: 29px-radius surface, 44px icon-only harness target; wrapping text switches to 24px-radius card/padding 6px without remounting textarea. This is measured text wrapping/ResizeObserver, not a guessed character threshold (`src/client/components/chat-ui/ChatInput.tsx:619`, `src/client/components/chat-ui/ChatInput.tsx:1614`).
- Phone always stacks field across top, then plus/provider-model/mode and mic/send; grid column gap 4px, row gap 2px, card radius 24px/padding 6px (`src/client/components/chat-ui/ChatInput.tsx:86`, `src/client/components/chat-ui/ChatInput.tsx:1548`). Targets 36px, glyphs commonly 20px. Desktop round action becomes 44px; desktop arrow glyph 24px (`src/client/components/chat-ui/ChatInput.tsx:686`, `src/client/components/chat-ui/ChatInput.tsx:1410`).
- Primary send: slate-600/white in light, white/slate-900 in dark, disabled white/60 with slate-700; pending uploads disable it. Running/no-sendable-draft shows stop square, not a generic loading spinner (`src/client/components/chat-ui/ChatInput.tsx:543`, `src/client/components/chat-ui/ChatInput.tsx:1387`). Transcribing uses Loader2 spin and disables recording action (`src/client/components/chat-ui/ChatInput.tsx:1348`). Existing keyboard/screen-reader activation paths must remain.

### Settings

- Desktop navigation width 200px; mobile horizontally scrollable section tabs. Main content max-width 896px, `@container`, padding 16px mobile/24px desktop, top 32px/64px, bottom 128px (`src/client/app/SettingsPage.tsx:215`, `src/client/app/SettingsPage.tsx:258`, `src/client/app/SettingsPage.tsx:310`).
- `SettingsGroups/SettingsGroup/SettingsRow` are reuse entrypoints, not generic new cards: group gap 32px, radius 16px, border, card/40 fill, divided rows, 17px heading inset (`src/client/app/settings/shared.tsx:130`, `src/client/app/settings/shared.tsx:253`). Rows: px16/py10, horizontal gap16 increasing to32; title 14px/500, description13px/20px. Narrow wide-controls drop below text; wide columns place them right (`src/client/app/settings/shared.tsx:324`).
- Row controls intentionally look like unboxed text accessories: 36px targets, right-aligned muted values, foreground on hover/focus/open, focus underline; settings fields remove primitive border/fill/radius and change alignment with container width (`src/client/app/settings/shared.tsx:24`). Actions use foreground or logo for prominent, hover dimming, press scale .97, disabled .5 (`src/client/app/settings/shared.tsx:95`). Do not substitute pill buttons into these rows.
- Providers page: Accounts maps `AuthCard row textActions`; loading shows 16px Loader2 and muted copy. Defaults dropdown includes Last Used and all providers, but individual provider defaults rows are explicitly written for the five providers (`src/client/app/settings/ProvidersSection.tsx:216`, `src/client/app/settings/ProvidersSection.tsx:261`). Add future defaults using the same row and `ChatPreferenceControls`, not a separate settings visual language.
- Auth actions cover installing/sign-in/update/checking, connected emerald Check, inline errors and existing login panels (`src/client/components/auth/AuthCard.tsx:253`). Plain actions have underline focus and busy spinner/disabled .5 (`src/client/components/auth/AuthCard.tsx:68`). Notices preserve error role alert, destructive /20 border and /5 fill; warning uses neutral card/40 (`src/client/app/settings/shared.tsx:173`).

## Responsive and theme behavior

- Pinned Tailwind default viewport breakpoints: sm=40rem (640px), md=48rem (768px), lg=64rem (1024px), xl=80rem (1280px), 2xl=96rem (1536px). Kanna adds 3xl=125rem (2000px), not a new mobile threshold (`src/index.css:183`).
- Composer and sidebar explicitly query `max-width: 767px` (`src/client/components/chat-ui/ChatInput.tsx:669`, `src/client/app/KannaSidebar.tsx:856`); chat's mobile overlay uses width <768 (`src/client/app/ChatPage/index.tsx:201`). Test 767/768 boundary, not just screen labels.
- Settings `@2xl:` is a **container** breakpoint of 42rem (672px), not viewport 1536px. It is relative to the content column marked `@container` (`src/client/app/SettingsPage.tsx:317`, `src/client/app/settings/shared.tsx:40`). Keep working when sidebar/panes narrow a wide window.
- `.dark` is applied to document root. Theme preference accepts light/dark/system, defaults system and follows system changes; updates are through app-settings store, with metadata/color-scheme sync (`src/client/hooks/useTheme.tsx:4`, `src/client/hooks/useTheme.tsx:45`, `src/client/hooks/useTheme.tsx:61`). General settings exposes all three values (`src/client/app/settings/GeneralSection.tsx:58`). Temporary capture `.light` preview is not a persistence test.
- Page root fills height and hides overflow, body min-height 100dvh; safe-area helper reads bottom inset (`src/index.css:495`, `src/index.css:557`). Native Mac uses `.kanna-mac-app` and real window inset/radius variables (`src/index.css:3`); no native screenshot coverage here. Fine-pointer hover variant requires both hover and pointer:fine (`src/index.css:11`); do not infer touch hover from desktop screenshots.

## Sixth-provider preservation checklist (future work, not implemented)

- [ ] Extend existing typed catalog/icon entrypoints; monochrome currentColor SVG at existing 16px slots, hidden decorative mark plus accessible name/tooltip. Keep separate auth-service mapping only if the actual auth contract requires it. No provider-specific colors, cards or new token system.
- [ ] Keep one equal-flex segmented strip inside existing 288px menu; preserve signed-out sorting, indicator, arrow wrap/focus and accessible labels. Six slots have less width: check actual hit targets and no clipping rather than widening/replacing menu by assumption.
- [ ] Use shared Model/Effort/Mode/Fast availability derivation and existing settings accessory rows. Audit provider-specific branches; never expose unsupported options or accidentally inherit Codex reasoning. Preserve pending-switch/context badges and next-message notice.
- [ ] Check all shared icon consumers, hardcoded provider defaults rows and command-palette options; preserve current New Chat/composer layout and error/loading/disabled behavior. No backend/provider changes are authorized by this baseline task.
- [ ] Existing tests to extend when integration is authorized: `src/client/components/chat-ui/ComposerHarnessMenu.test.tsx:66` (ordering/options/context), `src/client/components/chat-ui/ChatInput.test.ts:126` (composer), `src/client/components/chat-ui/ChatInput.test.ts:267` (phone), `src/client/lib/composer.test.ts:1` (availability), `src/client/hooks/useTheme.test.ts:1` (theme metadata). Tests exist; none were run here.

### Small visual acceptance gate

All boxes remain pending; supplied control captures are reference evidence, not PASS for future code.

- [ ] Desktop 1728x958, dark and light: compare control-only crops; existing spacing, Body type, neutral surfaces, 12px-radius/288px picker and monochrome icons unchanged except added provider slot.
- [ ] Emulated mobile 390x844 and narrow 360px, dark and light: chip stays below textarea, picker stays in viewport, no clipped icons/labels or unexpected horizontal page scroll. Repeat 767/768 transition and narrow settings container.
- [ ] Keyboard: Tab reaches/names provider trigger; menu arrows change selection/focus; Model/Effort/Mode usable; Escape/outside close returns sensible chat focus. Verify visible focus despite known global ring suppression; do not mark absence as acceptable merely because it predates integration.
- [ ] Compare hover/open/selected/signed-out/disabled/loading and staged/context states using controlled data without sending a real prompt. Check reduced motion; verify actual settings light/dark/system separately if persistence is in scope.
- [ ] Real mobile keyboard/safe areas, zoom/accessibility, native Mac window chrome and full settings layouts need separate evidence; CDP crops do not establish them. Confirm deployed revision before treating any screenshot/source difference as a regression.

## Validation of this baseline

Documentation-only check: verify branch/revision/remotes, every local `path:line` reference exists within the cloned file, theme-table values match root/dark definitions, `git diff --check` is clean and tracked product source equals HEAD. Worktree additions are this README and its seven evidence files (five PNGs, computed styles and checksum manifest). No dependency/runtime checks or visual PASS for provider integration claimed.

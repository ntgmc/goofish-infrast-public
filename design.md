# Goofish Infrastructure design

Use this guide for layout and interaction changes. Runtime values live in
[tokens.css](tokens.css); reuse its tokens rather than copying color, spacing,
typography or component mappings into another file. Feature behavior and routes
live in [V2 workspace](docs/v2-workspace.md).

## Visual system

- The workspace is a base operations console. Keep routes stable and put
  readings, assignments and actions ahead of explanatory copy. Documents
  use a continuous reading column with an index when needed.
- V2.5 is the default. Use a navy navigation rail, cyan section labels, a
  gold position marker and warm gold primary actions. Light mode pairs an
  ice-blue canvas with white surfaces and deep teal selections. Dark mode
  layers blue-black, slate and lighter insets with bright aqua selections.
  Links and keyboard focus use dedicated blue tokens. Keep `base-outline.svg`
  in spare rail space so it never pushes a destination below the fold.
  V3 Alpha uses pale gray or midnight surfaces, slate text and indigo accents.
  V3 Beta uses warm white or charcoal surfaces, ink actions, copper position
  markers and teal links.
  Facility gradients distinguish trading, manufacturing and power.
  [V3 tokens](src/pages/v3/tokens.css) follow the document `data-ui-version`.
  Alpha uses `3-alpha` and Beta retains `3` for existing selections. Apply
  V2.5 until the site features confirm access to the saved version. Use
  `[data-ui-version|="3"]` for styles shared by both. All three versions share
  routes, state and components.
  Map both themes to the shared semantic tokens at the root and within
  `.v2-app`, `.v2-drawer`, `.admin-app` and `.admin-dialog`.
- Scope V2.5 presentation to `:root[data-ui-version="2.5"]`, including
  portalled content. Keep the two V3 palettes in their existing stylesheet.
  In V2.5, use the same `data-product` for overview readings, income rows and
  contribution bars. LMD uses trading blue, experience uses drone violet,
  gold uses manufacturing amber, orundum uses rose, and equivalents use
  power green. Keep units quieter and missing readings neutral. Compare
  changes with signed text and color. A negative gold balance can be planned
  consumption. Keep its stock duration and configuration action together.
- Use system fonts for Chinese headings and body text. Keep Geist first for
  Latin body text and the existing monospace stack. When local fonts lack a
  glyph, load the corresponding bundled Noto Sans SC subset. Use tabular
  numbers for production, prices, efficiency and time.
- Pair selection color with a check, marker or weight change. Destructive
  actions use semantic red. Secondary actions use a quiet surface and visible boundary.
- Use one primary containment layer. `.tool-inset` is a ruled region inside
  `.tool-panel`, not another card. Prefer open data regions to nested panels.
- Public pages lead with actual product evidence. Documents use a reading width
  of 60–65ch, line height of at least 1.65 and left-aligned copy.
- Allow headings to wrap, use `min-width: 0` in constrained columns and keep
  dense tables or graphs scrollable within their own region.

## Workspace and admin

The shell owns page headings, navigation, theme and utility actions. Standalone
public pages use `PublicPageLayout.tsx` and the same V2 content components. V2 supporting
pages use `src/pages/v2/pages/` and `.v2-page-section` in `workspace-pages.css`;
admin uses `AdminShell.tsx` and `admin.css`. Reuse business hooks and specialized
editors, binding dialogs, task progress and comparison charts.

| Area | Composition |
| --- | --- |
| V2 navigation | Fixed brand and bottom help/appearance controls with independently scrolling task links. V2.5 and V3 Beta search available destinations. Enter opens a single match and Escape clears the query. Links preserve the profile. Editors open drawers. |
| Top bar | Breadcrumb and current location beside notification/account utilities. Keep one compact row on phones, moving secondary actions into “更多操作”; preserve full accessible labels. |
| Overview | Keep readings, tabs and shift times above the assignments. V2.5 and V3 Alpha use a room grid. V3 Beta aligns facilities, people, products and efficiency in rows with a filter for staffing changes. All versions retain search and show match counts per shift. V2.5 and V3 Beta support handovers and independent shift selection inside facility details. Flag unknown teams separately. |
| First schedule and authentication | Keep the current task and its action together. V3 Beta expands a four-step checklist on demand. Use `shift-map.svg` to illustrate shifts and operator assignments on onboarding and sign-in surfaces. 基建 refers to the in-game base. |
| Generation | Preparation beside execution, with compact editable summaries and an explicit generate action. Keep the action and charge summary visible without covering content. |
| Tools | Search by purpose across 基建、干员养成、材料与仓库. V2.5 groups cards by color and heading, with full-width descriptions on phones. V2.5 and V3 Beta offer category filters. V3 Beta uses a directory and switcher on detail pages. Omit empty groups. |
| Accounts, history, announcements | Searchable index and one selected detail region. V3 Beta shows record actions in the selected row. Keep saved configurations separate. |
| Cultivation | Separate target queue from resource planning; keep add/edit actions available. Material acquisition, synthesis and calendar have independent views. |
| Inventory | V3 Beta lists expiring items first and offers an expiry filter. Keep quantity and dates next to the item name. Keep confirmation in the item dialog and separate tasks from activity. |
| Settings and documents | One settings task at a time. Legal documents use a reading region with an adjacent index; FAQ uses search and disclosure. |
| Admin navigation | Group permitted destinations by task. All three versions use the same section search, compact header and collapsible sidebar on desktop. Keep section switching and refresh accessible in the mobile header. |
| Admin overview | Start with actionable work, reporting period and four counts. Keep the date selector, trend and daily table together. Show observation windows, data coverage and the population behind each rate near its value. |
| Admin records | Lead with search and common filters. Expand advanced filters on demand. Use table rows in wide containers and labelled records in narrow containers. Keep page selection, sort and page jump reachable in both layouts. Show batch actions after selection and distinguish failures and skipped targets. |
| Admin detail and editing | Identify the account and selected profile before offering related tasks or mutations. Summarize pending changes across tabs before saving. Keep reasons with the affected record and put destructive actions apart from routine edits. |
| Admin monitoring | Separate queue, service history and dead letters. Risk uses a case index and one evidence region. Preserve visited drafts and stop inactive polling. |

Menus retain keyboard navigation, visible focus, Escape dismissal and focus return.
Mobile navigation locks background scrolling and keeps a focus loop. Unread counts,
pending account switches, feature availability and unsaved drafts remain visible.
Admin operation safeguards are defined in [admin operations](docs/admin-operations.md).

## Drawers, dialogs and details

- Use a fixed compact heading, a bounded scrolling body and separate actions.
  Keep close controls visible, including image previews and nested dialogs.
  When content fits, avoid reserved scrollbar gutters or asymmetric padding.
- Keep the active profile, binding and import actions together in a compact header.
  V3 Beta aligns training and facility skills in a searchable roster.
  Keep each operator together on small screens. V2.5 and V3 Alpha use compact cards.
  Virtualize whole rows, retaining focused and adjacent rows; reduce columns
  when text is enlarged. The full card is one keyboard-accessible trigger.
- `SharedCardDialog` shares background, artwork and name with its source. Keep
  source cards mounted and hidden during the modal, body text at natural scale,
  and source focus restored on dismissal. Use `layoutScroll` on scroll hosts
  and projection roots for dialog/return portals.
- Dismissal releases the modal, scroll lock and focus trap immediately. Decorative
  return portals are inert; scrolling, resizing, another selection or reduced
  motion cancels their return animation. Do not reopen hover previews on focus return.
- Material routes use `stationaryContent` so graph coordinates stay fixed during
  the surface transition. Keep local scrolling and the selected material visible.
- Facility details lead with product, efficiency and shift production. Align
  operator identity, skills and mood tracks. Show actual start/end readings;
  clamp only the drawing, use the selected maximum mood (default 24), and leave
  missing data unavailable. V2.5 shows the final level as a solid track and
  hatches the interval between readings. Collapsed skill details stay inert
  and hidden. Roster filters distinguish ownership and elite stage.
- Feedback keeps its tabs and frame steady. Protect drafts and pending requests;
  empty forms may dismiss through the overlay. Associated IDs expand on demand.

## Feature presentation

- Launch AI explanations from the result toolbar in V2.5 and on phones.
  Keep the local Amiya portrait and label next to Export. On V3 desktop the
  floating avatar stays visible when closed. The floating dialog leaves the
  schedule usable. Move the desktop avatar and title bar together with the
  pointer or arrow keys and
  clamp within the visible workspace, clear of the rail. Preserve position and
  generation state per report. Escape returns focus to the launcher.
  Render Markdown and locally scroll tables; show streamed text progressively
  without replaying old text or placing partial text in the query cache.
  Billing, consent and saved-answer rules live in [AI explanations](docs/ai-schedule-explanation.md).
- Pricing prioritizes the execution outcome, free-start/redemption paths and
  accurate plan terms. Align prices, quotas and purchase actions in columns on
  desktop, or rows in V3 Beta. Group common benefits below the plans and link
  directly to the filterable comparison. Mobile uses a wrapping native plan
  selector and one selected plan. Keep UID binding and activation beside
  purchase. Capability chapters may use one sticky visual on wide screens;
  smaller screens and reduced motion show visuals inline. Preserve native scroll.
- Keep plan headers visible in the entitlement table, merge equal adjacent
  values and retain custom capability rows. Examples remain distinguishable from
  measured benchmark evidence; use published data and theme-matched screenshots.
  Do not copy prices, quotas or availability into design rules; see
  [product copy](docs/product-copy.md) and [site comparison](docs/site-benchmark.md).
- Purchase dialogs and pages share product content. Prioritize the listing action,
  binding terms, delivery expectation and support. Generate QR images locally from
  the selected link, with dark modules, white background and a four-module quiet
  zone. Keep direct purchase usable if QR generation fails; disclose media on
  phones unless it is the only purchase route. See [purchase configuration](docs/v2-workspace.md#购买与公开图片).
- Service status pairs labels and icons with distinct colors/patterns from
  `service-status.css`. Unknown periods remain neutral and hatched. History has
  one Tab stop, arrow navigation, Home/End within a day and Ctrl for the week.
  Preserve missing-data states, retry and incident updates.

## Motion and loading

Use motion for navigation, a changed value or the object being used. Reuse existing
motion components and timing tokens. Avoid bounce, overshoot, parallax and nested
stagger cascades.

- Navigation keeps the rail and top bar still. Scoped page snapshots use a 90ms
  departure and 220ms/6px entrance; the fallback starts at 72% opacity. Loading
  stays live, deferred content restores scroll/focus after mounting, and newer
  navigation cancels old transitions without discarding drafts.
- Shift changes retain room shells and slots, crossfading occupants only.
  Departing content leaves keyboard/accessibility navigation immediately. Room
  geometry may transition over 280ms; text and portraits keep their native scale.
- `SharedCardDialog` uses the existing damped morph with no bounce. Facility
  details animate only expanded content height/opacity; material graphs reveal
  the selected column before neighbors and connectors.
- Stable list items reveal once per mounted list, inside virtual positioning
  shells. Search results show immediately; focus and large scroll jumps skip
  reveals. Shared geometry updates on selection, not virtual scrolling.
- Data refresh keeps readable results and drafts. Use row-shaped placeholders on
  first read and pagination, a compact accent status ring, and a longer-wait
  message after eight seconds. Confirm success only for a completed new revision;
  failures, partial updates and cancellation retain their actual state.
- Changed readings interpolate in place; unchanged cards do not replay. Fresh
  generated results may settle metrics and room groups once. Income bars remember
  their reveal per result. Keep accessible final values and units stable.
- Generation progress follows actual stages. Waiting, running, saving,
  reconnecting and terminal states remain distinct; confirmed completion reaches
  100% before the card collapses. Timers remain still and terminal states stop loops.
- Pricing amounts use the configured value. Headline benchmark counters may reveal
  once; evidence, units, denominators and dense readings stay stable. Pointer-only
  tilt/spotlights stay off touch devices; pause loops in hidden pages.
- Update prompts use published release notes. Returning-build summaries load on
  demand; first visits stay quiet. Record a refresh target before reload to avoid
  duplicate prompts. Keep theme and the update surface continuous across reload.
- Admin motion previews require a server-confirmed session. The inspector also
  requires an explicit per-user browser preference, off by default. Disabled
  inspection installs no observers; disabling it, switching users, session loss
  or navigation tears down the recorder and preview. Replay uses inert detached
  copies and never runs business callbacks, writes
  refresh markers, submits jobs or affects billing. Hide it while a modal owns focus.

App and system reduced-motion settings show final content directly, removing
translation, scaling, layout/ink effects and chart drawing. Any retained opacity
transition is at most 150ms. Admin replays stay local to the preview.

## Responsive and accessibility checks

Collapse secondary columns below 80rem, rails/selection columns below 60rem, and
dense controls below 40rem. Verify 320, 375, 414 and 768px, both themes, keyboard
navigation, enlarged text and reduced motion. Interactive targets are at least
44×44px. Root overflow clipping must not hide component defects.

Use actual loading, empty, unavailable, error and populated states. Feature and
permission behavior remain owned by their implementation and topic documents;
validation requirements are in [agent validation](docs/agent-validation.md).

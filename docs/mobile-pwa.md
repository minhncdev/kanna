# Mobile PWA and Web Push handoff

## Status: Task3 LOCAL closed; iPhone acceptance pending

2026-12-02: mobile shell, opt-in UI and server completion delivery are connected.
`src/server/server.ts` now initializes the manager, chains the shared terminal
callback, serves authenticated routes, stops delivery on shutdown and disables
service-worker caching. Existing file-tracker/auth/cloud/history behavior is
preserved. No agent/provider/history events or shared schemas were changed by
this hookup. Native-history imports/previews do not generate completions.
No deployment, installed-app restart, real-device subscription or live push was
performed. Final local snapshot passed focused PWA tests, `bun run check`
(typecheck plus client/export/demo/server builds) and the full `bun test` suite.
The history wrapper flex sizing defect is fixed without changing history logic.
LOCAL closure is not a stable-release or physical-iPhone acceptance claim;
the owner will test keyboard/app switching, live push and OS badge separately.

## Mobile layout

- `src/client/lib/mobileViewport.ts`: layout/visual viewport geometry, mobile only;
  observes pageshow, visibility, window focus/resize/orientation, document focus
  and visual viewport resize/scroll. Delayed remeasure handles resume ordering.
- At the existing narrow (<768px) breakpoint, root owns safe areas once,
  including top, landscape sides and bottom. Bottom
  inset is zero while a focused editable control and viewport shrink indicate a
  keyboard. Composer retains its normal gap, not a second safe-area inset.
- Sidebar fits shell rather than bypassing it with a fixed 100dvh viewport.
  Widget overlay no longer duplicates root insets. Settings/projects/auth use
  the same root. Desktop/native desktop dimensions are unchanged.
- No blur, focus replacement, transcript scroll assignment or draft mutation.
  Only accidental document scrolling is reset; nested scrollers remain intact.
  Pinch zoom is left to the browser; viewport meta no longer disables zoom.
- Limitation: JavaScript cannot distinguish every WebKit stale-keyboard metric
  from a real keyboard while the same textarea remains focused. Real-device
  resume/rotation tests remain required; geometry mocks are not iOS proof.

## Push behavior and privacy

- Explicit Settings > General > Notifications > Background notifications action.
  Never request permission on mount. Existing consent may restore its existing
  subscription without prompting. HTTPS/secure context, Notifications API,
  PushManager and service workers are feature-detected.
- iOS/iPadOS 16.4+ require an installed Home Screen web app and a permission
  request initiated by user interaction. OS settings/Focus can suppress alerts
  and badges. Badging API support varies; no badge is promised on unsupported OS.
- New standard Web Push implementation: no previous service worker/server push
  transport existed. Reuses existing `EventStore.onTurnEnded`, chat unread,
  outcome and `tracksUnread` semantics rather than inferring events from tokens,
  sidebar transitions or imported native history. Native/cloud auth and existing
  sound/browser-popup behavior remain, except duplicate completion popups are
  suppressed on this opted-in browser.
- Successful and failed terminal turns count as unread chat completions. Failed
  body says `A chat needs your attention.` Cancelled turns add no completion;
  they do not erase a prior unread completion. Hidden/unadopted subchats do not
  count. Count is **unread chats**, not tokens or total turns; further turns in
  the same unread chat replace its completion marker.
- Lockscreen title is `Kanna`; body is generic. No title, project path, prompt,
  transcript or error content is sent. Encrypted payload includes opaque chat
  route ID, completion ID, outcome, revision and count. A push service still sees
  endpoint, timing and encrypted payload size, as required by standard Web Push.
- A notification tap navigates to its same-origin chat and does NOT acknowledge
  unread. A focused, visible, server-ready transcript at its end may acknowledge
  the exact completion ID. Stale acknowledgements cannot erase a newer turn.
- Worker persists dedup/revision state in IndexedDB, keeps newest badge under
  out-of-order deliveries, closes acknowledged notifications, and handles
  unsupported badge APIs. There is **no fetch cache/offline transcript cache**.
- Other sleeping devices are not sent silent badge-only pushes after a read:
  Web Push requires user-visible notifications. Their badges reconcile on their
  next foreground sync or completion push. This is not instant cross-device
  background badge clearing.
- Delivery is best effort: TTL 24h, bounded transient retries, stable per-chat
  topic/tag, dedup in worker. Offline/failure does not clear unread. A restart
  preserves keys, subscriptions, completion ledger and dedup; unsent completions
  are NOT replayed on boot. 404/410 remove expired subscriptions. OS/browser
  may still deny or delay delivery; server must remain running and online.

## Server-owned setup (manual, no secrets in chat)

Set `KANNA_WEB_PUSH_CONTACT` in the existing server launch environment to an
operator-owned `mailto:` or HTTPS contact URL. Do not paste secrets into chat.
An example placeholder, not a real credential:

```text
KANNA_WEB_PUSH_CONTACT=mailto:operator@example.com
```

On first configured startup, keys are generated under the selected server data
folder, `web-push-vapid.json`; subscriptions/ledger use `web-push.json`. Both
contain sensitive material and are mode 0600. Back up privately; never commit,
print or copy their contents into reports. Existing malformed files fail closed;
they are not silently replaced. Replacing VAPID keys requires browser opt-in
subscription renewal. No VAPID secret is exposed by status API.

Endpoints require authenticated machine owner via existing password session or
trusted paired-cloud proxy; anonymous loopback is insufficient. This repository
has one machine owner, not per-user chat ACLs. Do not reuse this design for a
multi-tenant proxy without principal-scoped subscriptions, chat authorization and
ledger isolation. The proxy's existing machine-owner/account gate must remain in
front of the route; never treat arbitrary forwarding headers as authentication.

Subscription validation permits exact known provider origins only:
`web.push.apple.com`, `fcm.googleapis.com/fcm/send/`,
`updates.push.services.mozilla.com/wpush/v2/`. HTTPS only; no credentials,
non-default port, fragment or redirect. P-256 point/auth lengths are validated.
Unknown vendor endpoints fail safely, requiring an explicit allowlist review.
No arbitrary URL fetch, new relay or third-party application service is added.
JSON body limit is 8 KiB and subscription limit is 64 per machine. Outbound
requests have a 10s timeout. HTTP status/log errors never include endpoint
capabilities, key material, private body text or storage paths.

## Connected server integration

- `src/server/server.ts` initializes `WebPushManager` after `store.initialize()`;
  bad contact disables configuration and corrupt/unreadable private state disables
  push only. The main server remains available; logs contain no key/endpoint data.
- Existing `store.onTurnEnded` retains file tracking and forwards a shallow chat
  snapshot to `recordCompletion`. Every provider uses this shared terminal path;
  no per-provider hooks, token events or native-history replay are introduced.
- Routes run after existing Host/Origin and password/trusted-proxy gates. Raw
  tunnel and anonymous local requests cannot enroll subscriptions. Forwarded
  HTTPS scheme is trusted only with existing `trustProxy` configuration.
- Shutdown drains/stops push before cancelling agents. `/push-sw.js` gets
  JavaScript MIME and `Cache-Control: no-store`; client registration also uses
  `updateViaCache: "none"`.
- No pending push hunks in agent.ts, qoder-acp.ts, shared types/protocol,
  event-store, read-models, ws-router or generic history/chat state.

## Final local verification: 2026-12-02

One consistent snapshot was copied from the current dirty worktree (885 files,
excluding `.serena`, dependencies symlinked; no install). All commands used a
fresh isolated HOME/config, `GIT_CONFIG_GLOBAL=/dev/null`, analytics disabled and
`KANNA_WEB_PUSH_CONTACT=synthetic-invalid`. No native provider request was sent
by the browser smoke. No timeouts were increased and no tests skipped.

```sh
bun test src/client/lib/mobileViewport.test.ts src/client/lib/webPush.test.ts src/client/app/useWebPushChat.test.ts src/server/web-push.test.ts src/server/web-push-transport.test.ts src/server/push-sw.test.ts src/server/web-push-hookup.test.ts
bun run check
bun test
```

- Focused: **23 PASS / 0 FAIL / 147 assertions / 7 files**, exit 0.
- Check: **exit 0**, including typecheck and all four production build targets.
- Full suite: **3547 PASS / 0 FAIL / 11174 assertions / 2 snapshots / 258 files**,
  62.36s, exit 0. Both previously reported PWA 503 failures are absent.
- Hookup fixtures supply a synthetic contact and restore unset env by deleting
  the property, not assigning `undefined`. Earlier contact-unset hookup-only
  run also passed 3 tests / 24 assertions.
- Build warnings remain: stale Browserslist data, large chunks and modules with
  mixed static/dynamic imports. Browser smoke logged expected 404 cloud-machine
  discovery on the unpaired server and a deprecated Apple metadata warning.
  These are not test failures; no unrelated fixes were bundled.

Local evidence root (temporary, not committed):

```text
/var/folders/10/hlnytz7x7gv5fcxb36s_vwd80000gn/T/kanna-pwa-local-close-acjchsni
```

`source/` contains the tested snapshot; `source.sha256` records every copied
file; `metadata.json` records source HEAD; `verification.json` records counts,
source-drift checks and SHA256 of logs/screenshots/browser results. Logs are
`evidence/focused.log`, `evidence/check.log`, `evidence/full.log`.

```text
source.sha256 SHA256:
4fe948c98f5ffa6177c15aea51d99dbeceee107e7bc0ba22ea40b3e706c6f0c9
full.log SHA256:
80dcfdfa600c76336555816a75a93810e69505446df1a0c51807ed9b7c7f935c
src/server/agent.test.ts SHA256 (unchanged):
c30875ffd91a7c21ffc7109f40b571a3284d257c2b6eb8bdf9e628e411248d75
```

Snapshot source and live source both matched the manifest after tests and
browser smoke, before this documentation-only results update. No build outputs
in the working repository were replaced by this verification run.

### Browser/backend smoke

Fresh synthetic project/chat, password auth, loopback ephemeral port, isolated
HOME/data/config and blocked/mocked outbound fetches. No real subscription,
permission prompt, provider prompt or device notification. Evidence includes
`kanna-pwa-close-browser.json`, `kanna-pwa-close-mobile390-light.png` and
`kanna-pwa-close-mobile360-sidebar-dark.png` under `evidence/`.

- Actual built page at 390x844 and 360x780: no horizontal document overflow;
  composer has positive geometry at the bottom after the source wrapper fix.
  No DOM override was needed for the final wrapper verification.
- Three synthetic keyboard/resume cycles: visual viewport 514px/offset40,
  then full height with stale offset300; root returns to 844px/top0 and retains
  draft/focus. Keyboard path uses bottom inset 0. A synthetic nested-scroll
  fixture retained scrollTop 125 across pageshow/focus. These are desktop
  geometry/event simulations, not native keyboard behavior.
- Synthetic top47/bottom34 insets at 360x780 place shell at y47..746 and Cloud
  footer bottom742. Settings also stays inside this shell without horizontal
  overflow. Light chat and dark sidebar inspected locally. Landscape 667x390
  and 844x390 layouts have no horizontal overflow and retain the draft; >=768px
  intentionally keeps the existing desktop responsive breakpoint.
- Mocked denied permission shows guidance with zero permission prompts. Mocked
  granted PushManager enrolls only a synthetic subscription; real browser worker
  activates and receives no-store JavaScript. Server completion calls the
  mocked transport once; unviewed count and mocked app badge become 1.
- Direct store completion deliberately does not simulate an agent broadcast.
  A synthetic Pin UI action refreshes shared snapshots; once the transcript is
  focused/visible/current, automatic read changes completion count and mocked
  badge to 0. This also exercises the guard against acknowledging stale rows.
- Actual browser IndexedDB records foreground worker sync at count0. Worker
  notification route/dedup/out-of-order/failure/reset and unsupported platforms
  remain mock tests, not live push transport. No lockscreen notification shown.
- Opt-in disabled, own test service worker unregistered and own server stopped
  after smoke. Installed localhost3210 and all remote services remain untouched.

### Owner acceptance still pending

Task3 is closed **LOCAL only**. Owner will check physical iPhone Home Screen
keyboard open/closed, repeated app switching, rotation (including wide landscape),
real safe areas and retained transcript scroll/draft/focus. Actual HTTPS push
subscription, sleeping/background delivery, tap route and OS app badge require
owner acceptance. Configure the operator contact and authenticated HTTPS server
as above; no secrets need to be shared in chat. Badges/alerts may be denied or
delayed by platform settings. No emulator/mock result is native iOS PASS or a
stable-release approval.

## Task write set

Existing PWA integration/layout files: `index.html`, `src/main.tsx`,
`src/index.css`, `src/client/app/App.tsx`, `src/client/app/KannaSidebar.tsx`,
`src/client/app/ChatPage/index.tsx` (safe-area and wrapper flex sizing only),
`src/client/app/settings/GeneralSection.tsx`, `src/server/server.ts`.

New files: `src/client/lib/mobileViewport.ts`,
`src/client/lib/mobileViewport.test.ts`, `src/client/lib/webPush.ts`,
`src/client/lib/webPush.test.ts`, `src/client/app/useWebPushChat.ts`,
`src/client/app/useWebPushChat.test.ts`,
`src/client/app/settings/WebPushRow.tsx`, `public/push-sw.js`,
`src/server/web-push.ts`, `src/server/web-push.test.ts`,
`src/server/web-push-transport.ts`, `src/server/web-push-transport.test.ts`,
`src/server/web-push-routes.ts`, `src/server/push-sw.test.ts`,
`src/server/web-push-hookup.test.ts`, `docs/mobile-pwa.md`.

The final LOCAL closure follow-up changes only
`src/client/app/ChatPage/index.tsx` (one wrapper class) and `docs/mobile-pwa.md`.
The preceding hookup/contact fix changed `src/server/server.ts`,
`src/server/web-push-hookup.test.ts` and this document. Other PWA modules and all
Task1/2 logic are preserved; no provider/agent source or test fixture was edited
by this closure follow-up.

## Official references verified directly over HTTPS

`web.run` returned empty results in this session; pages were retrieved directly
from their official hosts. Retrieved on 2026-12-02:

- WebKit: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- WebKit: https://webkit.org/blog/13966/webkit-features-in-safari-16-4/
- MDN: https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport
- MDN: https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe
- MDN: https://developer.mozilla.org/en-US/docs/Web/API/Navigator/setAppBadge
- MDN: https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification

Transport uses standard Node crypto and RFC 8291 aes128gcm / RFC 8292 VAPID;
no dependency added. Mock decrypt/signature tests are not independent live
interoperability evidence.

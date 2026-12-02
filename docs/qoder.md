# Qoder CLI provider

Kanna connects to the official Qoder coding CLI over ACP, not Qoder Desktop or
its private plugin protocol. Start a new Qoder chat in Kanna; subsequent turns
resume that native CLI session. Existing Qoder Desktop conversations are not
imported or continued.

## Setup

Install Qoder CLI using its [official installer](https://qoder.com/install):

```sh
curl -fsSL https://qoder.com/install | bash
qoder --version
qoder login
qoder status --output json
```

Complete the browser login requested by the CLI. Check that `logged_in` is
`true`; do not share the full status output, which may contain account details.
Kanna discovers `qoder` on PATH or in its existing user-bin search locations;
`qodercli` is accepted as a fallback executable name.

Settings > Providers also offers Install, Sign In, Check Status and Update using
the existing account rows. Install uses the official installer; Update runs
`<discovered executable> update`. Sign In runs the native `login` command and
shows its Qoder HTTPS login link in Kanna's existing approval panel. If the CLI
does not print a complete link, run `qoder login` in a terminal, then Check
Status. Kanna neither reads nor copies Qoder credential files, and does not
show Qoder account identifiers.

## Sessions, approvals and models

- Every turn launches `qoder --acp --permission-mode default`. Before prompting,
  Kanna explicitly selects the advertised safe mode. The verified CLI reports
  its name as `Default` and description as `Prompts for approval`; Kanna uses
  that row's native ID. Missing or changed safe-mode metadata fails closed.
- Native permission requests use Kanna's existing question UI. Choose an offered
  one-time allow or reject option; Stop, discard, custom/unrecognized answers,
  or unavailable UI cancel the native request. Persistent allow choices are
  not offered or saved by Kanna. Native CLI permission rules still apply;
  Kanna does not reset or override those rules.
  Unanswered permission/form requests expire after five minutes and cancel the
  turn. The pending UI is aborted on timeout, native disconnect or Stop.
- Text arrives live over ACP as one replaceable runtime row with a stable ID.
  Each chunk updates that row before the prompt completes; a message/tool/turn
  boundary persists it once in the append-only transcript. Tool updates merge
  before one final tool-call/result
  pair is recorded; supplied content arrays replace previous content.
- The first session reports available model IDs/names through ACP. Kanna then
  updates the picker and caches the catalog for the next launch. Before that,
  `CLI Default` leaves model choice to the CLI; it is not an invented native
  model ID. `Auto` appears only if the CLI advertises it.
- Later turns prefer native `session/resume`. A CLI advertising only
  `session/load` uses that instead, without replaying old messages into Kanna's
  existing transcript. Missing native sessions fail rather than silently
  starting an unrelated conversation.
- Stop sends ACP cancellation, cancels pending questions, and bounds process
  cleanup. On POSIX, process-group escalation continues after the parent exits;
  descendants that leave that process group are outside this cleanup boundary.
  Normal session close is also bounded. The existing setting to
  disable preconfigured MCP servers passes Qoder's strict empty MCP config.

## Current limits

- Session forking is disabled in both the sidebar capability and server action;
  this adapter does not implement native Qoder forks.
- No Qoder plan, Auto Plan, reasoning effort, fast-mode, or bypass controls are
  exposed. Only the verified safe permission mode is supported.
- Model discovery/selection uses the CLI's verified legacy ACP model APIs.
  Config-option-only model selection is not implemented.
- No native usage-limit feed, Qoder skill discovery, or Kanna-specific tool
  bridge/delegator support. Native Qoder tools remain available under native
  permission checks.
- Plain file attachments follow the existing local-file-reference prompt path.
  Images use native ACP content blocks as described below, not local-file hints.
- Unrepresentable or invalid elicitation forms are cancelled, not guessed.
  In particular, multi-select labels containing `, ` cannot round-trip the
  existing question UI's comma-separated representation.

## Image attachments

Attach images using Kanna's existing upload/paste controls. The adapter sends
one ACP `image` block per image alongside the text block, with base64-encoded
file bytes and the detected `mimeType`. It checks the CLI's advertised
`promptCapabilities.image` before creating or resuming the native session.
Missing image capability fails explicitly; images are never silently dropped
or replaced by text paths.
An initialize-only preflight rejects unsupported image capability before the
send/queue command is acknowledged, preserving the composer's draft and image
chips. It never creates a native session or sends a prompt. Handshakes are
coalesced for up to 60 seconds; the delivery process checks capability again.
After changing/updating the executable, a cached failure may take one minute
to expire. A capability change between preflight and delivery remains a
post-dispatch transcript error, not a guaranteed draft restoration.

- Accepted MIME types: `image/png`, `image/jpeg`, `image/gif`, `image/webp`.
- Adapter limits: non-empty images, **5 MiB per image**, **20 MiB total per
  message**. These are Kanna limits, not guarantees about every Qoder model.
- Only regular files in this project's `.kanna/uploads` directory are read.
  Absolute/relative paths must agree; paths escaping uploads and symlink
  escapes are rejected. Actual byte size and detected file signature must
  match attachment metadata. Reads are bounded even if files grow after stat.
  Signature detection is not full image decoding; the selected model may still
  reject a corrupt image or unsupported image dimensions/animation.
- GIF bytes, including animation frames, are forwarded unchanged. Kanna does
  not flatten, decode or select frames. Correct byte delivery does not prove
  that a Qoder model interprets animation; only static GIF vision is live-tested.
- Send, queue drain and steer use the same image path. Validation runs before
  archive changes, queue removal or interrupting a running turn. Read failures
  reject the command so the existing composer can restore its draft; a queued
  item failing preflight remains queued. Validation runs again at delivery
  because a file can change while queued.
  A queued send also rechecks idle state after preflight, so a turn finishing
  during validation does not strand the new queued message.
- Native session/model errors after dispatch remain errors in the transcript,
  which keeps the original attachment references for retry. Image bytes and
  base64 payloads are not added to transcript/debug entries or diagnostics.
- Later turns, including turns resuming a native session, send their own
  attached images. Normal shutdown recovery sends the existing text-only
  continuation prompt; it does not re-upload past images.

## Verification

Verified on macOS with Qoder CLI **1.1.103** and ACP protocol **1** on
**December 2, 2026**: authenticated session setup, advertised safe-mode selection,
model discovery, a tiny prompt in an empty temporary directory, second-process
resume recalling a synthetic token, cancellation, and child-process cleanup.
Live text updates arrived before the final result on both completed turns.
Built-in tools, preconfigured MCP servers and settings sources were disabled
for the live prompts. No project content was sent and no tool was approved.

Adapter tests use ACP SDK peers for permissions, forms, replay suppression,
transcript hydration, invalid-output privacy and hung-close cleanup. Auth tests
cover discovery/status/install commands and split login-URL output. The actual
installer, updater and credential-changing login completion were not exercised.
Adapter tests inspect real ACP SDK prompt requests for exact image bytes/MIME,
multiple images, new/resume/load sessions, absent image capability, bounded
size checks, invalid signatures, missing files and path/symlink escapes.
Coordinator tests cover direct send, busy queue drain and steer with images,
resume tokens and retained attachment references. Invalid image preflight keeps
the queue and running turn unchanged. Composer tests cover accepted images and
unsupported-format warnings on desktop and phone without changing UI styles;
other providers retain their attachment behavior.

Native image delivery was also verified with the authenticated CLI on the same
date: an isolated temporary project sent a generated PNG with red/blue halves,
then a second process resumed that session and sent a new solid-green PNG.
Replies were `red, blue` and `green`, respectively, with live text updates,
zero tool calls, no timeouts and both child processes exiting. Only synthetic
images were sent; the user's attached image was not used. Follow-up real
Chrome/backend QA verified PNG/JPEG/static GIF/WebP, four mixed images, queue,
steer, reload persistence and invalid/read/size failures. Subsequent hardening
also tested native one-time tool allow/deny/cancel on disposable synthetic
files, an absent native session, and an isolated installed Kanna tarball.
Unsupported capability uses an ACP fake in the real browser/backend test;
timeouts, transport disconnects and the exact 20 MiB boundary use deterministic tests.
Other OSes, animation interpretation, live credential-changing login/logout,
and newer/older CLI versions remain unverified.

CLI **1.1.103 is the only tested version**, not a proven universal minimum.
Compatibility is gated by ACP protocol, image/resume capabilities and the safe
mode metadata above. Do not infer support for all versions numbered above it.
See [stable-readiness evidence](qoder-stable-readiness.md) for exact commands,
failed runs, artifact identity, remaining blockers and rollback instructions.

Protocol references: [Qoder ACP](https://docs.qoder.com/cli/acp),
[official ACP demos](https://github.com/QoderAI/qoder-acp-demos),
[session setup](https://agentclientprotocol.com/protocol/v1/session-setup),
[content blocks](https://agentclientprotocol.com/protocol/v1/content),
[prompt turns](https://agentclientprotocol.com/protocol/v1/prompt-turn),
[tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls).

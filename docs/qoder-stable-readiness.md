# Qoder stable-readiness evidence

Date: December 2, 2026. Status: **not release-approved**. The latest Task1
checkpoint below supersedes earlier source identities and final-check claims.
Earlier sections remain historical evidence, including every failed run.

## Latest Task1 checkpoint: title-process isolation and package verification

Evidence root:
`/var/folders/10/hlnytz7x7gv5fcxb36s_vwd80000gn/T/kanna-qoder-main-3zvq9tbe`.
Final evidence is under `task1-final/`; its frozen `source/` derives from MAIN's
835-file snapshot, with **only `src/server/agent.test.ts` changed**. No history,
PWA, production coordinator or adapter source changed in this batch. This report
was finalized in the repository afterward, outside the tested source manifest.

### Timeout diagnosis and fix

MAIN's preceding `full.log` has **3508 pass, 3 fail**: the Qoder late-enqueue
case exceeded the unchanged 5000 ms budget (5767.52 ms), plus two PWA failures.
The immediately preceding `killed 86 dangling processes` is Bun's timeout
cleanup, not evidence that Qoder cleanup killed those processes first. Official
Bun source at the installed revision `a7733435c` was inspected read-only;
`task1-final/Execution.rs` and `ProcessAutoKiller.rs` retain that evidence.

`agent.test.ts` mocked turn adapters but many fixtures left `generateTitle`
at its real default. A diagnostic run traced **52 Claude spawns and 33 Codex
spawns**, all from title generation/version checks/fallback, with no Qoder
spawn. See `agent-spawns.jsonl` and `agent-trace.log` (executable/stack only;
no prompt, credentials or image data). This establishes an unintended native
process source, not a one-to-one attribution of all 86 original processes.
The original timeout was not reproduced in isolation: **123 pass**, 9.67 s
before tracing, and **123 pass**, 11.80 s with diagnostic tracing.

Fix: one local `createCoordinator` test helper injects a no-I/O title generator
for all 61 fixtures; explicit generators in the three title tests still win.
The post-fix traced run has **123 pass, 0 fail**, 1.75 s, **zero native spawns**.
No timeout increase, skip, production behavior change or global module mock.
The full final run no longer reports the Qoder timeout or dangling cleanup.
Native title fan-out/resource interference is the supported diagnosis; the
exact blocked instruction in the original uninstrumented timeout is unknown.

### Exact checks on final frozen source

All test commands use `GIT_CONFIG_GLOBAL=/dev/null`, default test budgets and
the existing HOME. Working directory: `task1-final/source`.

| Command | Actual result | Log under `task1-final/` |
| --- | --- | --- |
| `bun test --preload ../trace-spawns.ts src/server/agent.test.ts` with `TASK1_SPAWN_TRACE` pointing to an owned evidence file | **123 pass, 0 fail**, zero CLI spawns; all three explicit title tests pass | `agent-after.log` |
| `bun test` | **3509 pass, 2 fail**, 3511 tests / 256 files, 59.29 s; exit 1 | `full.log` |
| Nine-file focused command listed below | **381 pass, 0 fail**, 9.41 s; exit 0 | `focused.log` |
| `bun run check` | **Exit 0**, TypeScript plus all configured builds | `check.log` |
| `python3 ../package-smoke.py` | **Exit 0**, real tarball install/start/status/cleanup | `package-smoke.log`, `package-result.json` |

All seven Stop/preflight regression paths and all five image delivery/resume
variants pass in the full and focused runs. The remaining failures are
`web-push-hookup.test.ts:56` and `:113`, expected HTTP 200 but got 503, alongside
`invalid KANNA_WEB_PUSH_CONTACT`. These belong to Herschel's PWA task; no PWA
fix or environment override was applied here. Full suite is **not green**.
Build warnings: stale Browserslist metadata and Vite chunks above 500 kB,
not compilation failures; no dependency refresh was performed.

Focused command:

```sh
GIT_CONFIG_GLOBAL=/dev/null bun test \
  src/server/qoder-acp.test.ts src/server/provider-auth.test.ts \
  src/server/agent.test.ts src/server/codex-app-server.test.ts \
  src/server/cursor-cli.test.ts src/server/grok-cli.test.ts \
  src/server/resume-turns.test.ts src/server/chat-commands.test.ts \
  src/client/components/chat-ui/ChatInput.test.ts
```

| Final identity | SHA-256 |
| --- | --- |
| `task1-final/source-hashes.json` (835 files) | `cde16184f2e41d893c7b4b2417527e057f15eeab1b85ddfb187a31e37ccdc0c8` |
| `src/server/agent.ts` (MAIN Stop/steer/dequeue fixes retained) | `0be62305f78b3e2af90712bc41db3a0eab29c904314157f57472150387618ff2` |
| `src/server/agent.test.ts` | `c30875ffd91a7c21ffc7109f40b571a3284d257c2b6eb8bdf9e628e411248d75` |
| `src/server/qoder-acp.ts` | `8ba39d0a649443e4d342117ff90fde5a9f81d28473fe5ca4c8a779b5fa28ccc0` |

The table above is the Task 1 checkpoint. Task 2 later added one
native-chat preflight before a queued message is removed from the queue;
`agent.ts` is now `79f5ffa22974ef2692871cdab04bae6056da1cae0e1d4fc92a4db780e31f6dff`.
The full suite was rerun on the integrated working tree: 3552 pass, 0 fail.
Task 1 focused evidence above remains tied to its recorded hashes.

### Native and packaged layers, kept separate

MAIN's `native-image.log` / `native-image.exit` record authenticated adapter
smoke on the identical current Qoder source: synthetic red/blue recognized,
then resumed green recognized; **2 successes, 2/2 native children exited**,
zero tools, no timeout. This batch inspected those results, did not repeat
paid calls. It is adapter evidence, **not a new browser UI run**. Earlier
browser evidence remains historical, not upgraded to final-revision coverage.

The prior package harness was read completely and adapted as
`task1-final/package-smoke.py`. Final snapshot was rebuilt by `bun run check`,
packed with `bun pm pack --destination <owned artifact directory>`, installed
fresh with `bun install --ignore-scripts`, and started from that installation:

- Artifact: `task1-final/package/artifact/kanna-code-0.89.1.tgz`.
- Artifact SHA-256: `9404e6b2cc44df4f561d7308ef2ee8cfd82c8ee3a0872c203a7ac11412931a39`.
- Installed bundle matches rebuilt snapshot SHA-256:
  `355e31fb8b481899d68e2eb689d609c59cd9ce1bb113a7340bf2436053b5e7fa`.
- Actual runtime: `--host 127.0.0.1 --port 59597 --strict-port --no-open
  --no-cloud`; `/health` returned 200. Supervisor PID **4077**; all 14 observed
  owned group PIDs (backend plus startup probes) are in `package-result.json`.
- WS `provider-auth` subscription confirmed temporary fake Qoder discovered
  with version **1.1.103**, status **signed_out**, and exactly the fake
  `--version` / `status --output json` paths. Other discovered provider CLIs
  were also disposable fakes. No native login, logout, update or vision call.
- HOME/config/data/cache/project/install prefix were fresh and temporary.
  Self-update, analytics, cloud and shell-env import disabled. Child command
  pinned to the artifact's own CLI; lifecycle scripts deliberately ignored.
- Cleanup signaled **only the newly created process group**. Every observed
  owned process exited; port **59597 closed**. Listener **3210** was measured
  before and after as **[23613]**, never hardcoded as a cleanup target.
  Disposable runtime/install/cache directories removed; artifact/logs remain.

Task1 code lease released after this checkpoint; MAIN owns integration and
remaining checks. No commit/publish/deploy, installed-service restart, global
installation/config change or Task2/Task3 edit. PWA failures block a green
combined release. Untested real network/auth-expiry/update/logout, other CLI
versions/OSes, animation interpretation, forks, usage feed and Kanna tools
bridge remain limitations documented below and in `qoder.md`. No stable claim.

## Historical Banach reconciliation (superseded checkpoint)

Canonical report: `docs/qoder-stable-readiness.md` in
`/Users/minhnc/Desktop/kanna`. Evidence root remains
`/tmp/kanna-qoder-stable-jFGebc`. No agent was delegated this reconciliation.

The reported Banach snapshot was `agent.ts` SHA-256
`b4b4a975fe139eeee400c8e1761cfd01d9b14dd98ead30833638390314d4cf9a`
and `qoder-acp.ts` SHA-256
`ade6ee5e0e7c33f7d0416702a071bc62892558f94b559c3a3b58337b55b103a9`.
Those differ from the prior handed-off snapshot (`reaudit-before-hashes.json`).
The capability finding had already been fixed, but the queue fix had missed
the UI's `message.enqueue` command, and descendant cleanup was still defective.

| Finding | Final disposition / regression evidence |
| --- | --- |
| P2: queue stranded when turn ends during preflight | Fixed `AgentCoordinator.enqueue` to attempt a drain after Qoder enqueue when not steering. Existing busy `chat.send` already had this recheck. `agent.test.ts` case `images reach adapter via late-message-enqueue with resume token; files remain text references` now ends the old turn inside image preflight, waits for its drain to settle, then checks exactly two adapter calls, empty queue and original attachment references. |
| P2: absent image capability loses draft/queue/old turn | Earlier initialize-only preflight is retained before send/enqueue mutations and before steer cancellation. Expanded `missing native image capability rejects before send, queue or archive mutation` checks idle and busy send/enqueue rejection, original queued item, unchanged transcript, active old turn and zero interruption. Adapter test also covers absent capability metadata, not only `image:false`. Browser draft/chip evidence below is from the initial batch, not a new browser run. |
| P2: parent exit skips process-group escalation | Fixed POSIX group signaling to remain available after leader exit; parent `close` no longer cancels the escalation timer, and unexpected close invokes cleanup. New `parent close still escalates its owned process group and kills TERM-resistant descendant` uses the default spawn path with a disposable executable fixture and real OS processes. Parent exits on TERM; descendant ignores TERM with stdio closed. Both must disappear after escalation. This is real process-lifecycle testing with a fake ACP executable, not authenticated Qoder. |

`reaudit-red.log`: **1 pass, 2 fail** before the two new fixes: capability
preservation passed, queue recovery failed, and the descendant remained alive.
`reaudit-green.log`: **3 pass, 0 fail** after fixes. The final queue regression
was then strengthened to end the old turn inside capability preflight; it is
also green in the frozen focused and full runs. No failing timeout was raised.

### Exact tested source

A concurrent worker changed only the expected disjoint native-history modules
during the first re-audit run. That run is retained as diagnostic, not certified
as one fixed source snapshot. It is not evidence those changes caused failures.
No history or PWA source was edited by this worker.

Final verification instead ran in the immutable local source copy
`/tmp/kanna-qoder-stable-jFGebc/review-snapshot` (844 copied files, no `.git`,
credentials or runtime profile). Dependencies use the existing `node_modules`
via a local symlink; `bun.lock` is captured. Its exact file manifest is
`review-snapshot-hashes.json`, whose SHA-256 is:

`ac599cf3f07eff44a83de0326c3abb9136cdd1d2a64dc9ad3020fdd53e3e0380`.

All manifest file hashes remained unchanged through tests/build/package smoke.
The code/test files below match both that snapshot and the repository at handoff:

| File | SHA-256 |
| --- | --- |
| `src/server/agent.ts` | `7bec7ca5065ad9a699fc2031f747fb86b194ac01ddc6ef8f429a18dfa8ade60f` |
| `src/server/agent.test.ts` | `b31a7c5a73353dc3e97a4b6d6de2b9cd09d65ba3f073fa58e5874770bc216deb` |
| `src/server/qoder-acp.ts` | `8ba39d0a649443e4d342117ff90fde5a9f81d28473fe5ca4c8a779b5fa28ccc0` |

The table above is the Task 1 checkpoint. Task 2 later added one
native-chat preflight before a queued message is removed from the queue;
`agent.ts` is now `79f5ffa22974ef2692871cdab04bae6056da1cae0e1d4fc92a4db780e31f6dff`.
The full suite was rerun on the integrated working tree: 3552 pass, 0 fail.
Task 1 focused evidence above remains tied to its recorded hashes.
| `src/server/qoder-acp.test.ts` | `d1fdaf572e6674d00ed72be13fc89882792f7210c5d09b46a14c43460bff125e` |
| `src/server/provider-auth.ts` | `efe92d79357dd547eebb9312353eca4b58a06e74b16288f9d289778feb201107` |
| `src/server/provider-auth.test.ts` | `e2e4dbb86644234aecc7011e83fe97d073486ba6fac0f4561f4e355c00d45121` |

This reconciliation changed only the first four files plus `docs/qoder.md` and
this report. Provider-auth files retain the earlier hardening changes. No
production history/PWA integration, terminal, orchestrator, UI style or shared
types/protocol/store/router edits were made in this batch. Documentation was
updated after executable-source validation and is not byte-identical to the
older documentation inside the frozen copy.

### Final checks: failures retained

Commands use `GIT_CONFIG_GLOBAL=/dev/null`. Unless labeled diagnostic, the
working directory is the frozen source copy above.

| Command / environment | Actual result | Evidence log |
| --- | --- | --- |
| Re-audit 10-file focused command in mutable repo | 393 pass, 1 fail: Pi delegator test timeout | `reaudit-focused.log` |
| `bun test` in mutable repo; history modules changed concurrently | 3484 pass, 10 fail, 8 errors; diagnostic only | `reaudit-full.log` |
| `bun run check` in mutable repo | Exit 0; diagnostic source set | `reaudit-check.log` |
| `bun test` in frozen copy | **3493 pass, 1 fail, 1 error**, 3494 tests / 248 files | `review-frozen-full.log` |
| `bun run check` in frozen copy | **Exit 0**, typecheck and all configured builds | `review-frozen-check.log` |
| Nine-file focused command below | **374 pass, 0 fail**, 2 snapshots | `review-frozen-focused.log` |
| `bun test src/server/pi-agent.test.ts`, normal HOME | 19 pass, 1 timeout failure | `review-frozen-pi.log` |
| Same Pi command, HOME set only for that process to an empty owned temp directory | **20 pass, 0 fail** | `review-frozen-pi-clean-home.log` |
| `bun test src/server/terminal-manager.test.ts` | **20 pass, 0 fail** | `review-frozen-terminal.log` |

Nine-file command (the earlier 10-file command additionally includes Pi):

```sh
GIT_CONFIG_GLOBAL=/dev/null bun test \
  src/server/qoder-acp.test.ts src/server/provider-auth.test.ts \
  src/server/agent.test.ts src/server/codex-app-server.test.ts \
  src/server/cursor-cli.test.ts src/server/grok-cli.test.ts \
  src/server/resume-turns.test.ts src/server/chat-commands.test.ts \
  src/client/components/chat-ui/ChatInput.test.ts
```

Frozen full-run failure is the existing idle Ctrl+C test at
`terminal-manager.test.ts:130`; its pending internal `waitFor` also produces the
unhandled timeout error. All three Qoder regressions, all orchestrator tests
and the Pi test passed in that full run. The earlier mutable run additionally
had orchestrator timeout/hook failures, an unexpected first broadcast chat ID,
and ENOENT cleanup errors after timed-out work. Those failures are not hidden
or called proven harmless; their root cause is unresolved.

Pi uses an in-memory credential and a loopback fake HTTP endpoint, not another
provider account. It still discovers shared HOME skills in
`pi-agent.ts:448`. Normal-HOME isolation failed while empty-HOME isolation
passed in 391 ms. Resource discovery is a plausible environment dependency,
not a proven exclusive root cause. No Pi/terminal/orchestrator source or test
timeout was changed. The successful alternative environment does not replace
the default-HOME failure or make the full suite green.

The five existing providers retain coordinator/adapter harness coverage; no
real-account regression request was made. Check warnings are Vite large chunks
and stale Browserslist metadata; neither blocked compilation. No dependency
database/global installation was updated to silence warnings.

### Final artifact and lifecycle outcomes

The frozen build was packed and freshly installed with `--ignore-scripts`
under `package-reaudit`, not over the installed Kanna. Actual commands and exits
are in `reaudit-package-result.json`; runnable harness is
`reaudit-package-smoke.py`.

- Artifact: `package-reaudit/artifact/kanna-code-0.89.1.tgz`, version unchanged.
- SHA-256: `dfa8a0c8ceb99f8c47faf4f9499bbf0e21128a9c8a7863a60cd97c1c06250bac`.
- Installed server bundle SHA-256 matches frozen build:
  `3bfc0422b52dda1981164c4e2f912f5916de972c60e1269d153dee0c9f2872ab`.
- Actual isolated start: `--host 127.0.0.1 --port 49633 --strict-port --no-open
  --no-cloud`; `/health` returned 200; supervisor/backend PIDs **79068/79070**.
- Both PIDs exited and port **49633 closed**. Installed **3210 / PID 23613**
  remained unchanged. Disposable install/profile/project/cache were removed;
  tarball, fixed source snapshot and evidence remain.
- This final package smoke uses fake Qoder discovery/status only, with no
  auth material. It is not final-revision native image/browser verification.
- New real-OS parent/descendant regression passes on the final source. Initial
  authenticated native allow/deny/cancel, absent-session handling, native PNG,
  UI draft retention, and restart-resume outcomes remain recorded below as
  **historical pre-reconciliation live evidence**, not rerun claims.
- Browser consent still blocks confirming the earlier own-tab closure/focus
  reset. No new browser action, native login/logout or native network-outage
  experiment was performed in this reconciliation.

**Ready for Banach re-review of these exact hashes, not a stable release.**
Shared-source lease is released at this checkpoint; subsequent history/PWA
integration invalidates the final source identity for their combined release.
Default-suite/Pi environment failures, browser follow-up, untested CLI versions,
network/auth-expiry scenarios and the limitations below remain release blockers.

## Initial hardening evidence (historical)

## Scope and environment

- macOS arm64, Bun 1.4.5, Qoder CLI **1.1.103**, ACP protocol 1. This is the only
  tested CLI version, not a proven minimum or a compatibility range.
- Existing dirty edits were preserved. This batch changed `qoder-acp.ts` and
  its test, `agent.ts` and its test, `provider-auth.ts` and its test, and Qoder
  documentation. No UI styling, history integration or terminal source changed.
- Synthetic images/projects only. No user image, credential file, keychain or
  token was read/copied. Existing native login was used through CLI commands.
- No commit, publish, real updater/installer, native logout, global config
  change or restart of the installed Kanna service occurred.
- Evidence root: `/tmp/kanna-qoder-stable-jFGebc`. Logs, scripts, screenshots,
  artifact and hash manifests remain there; disposable runtime data was removed.

## Defects fixed

| Defect | Fix and evidence |
| --- | --- |
| Native errors could impersonate a trusted message prefix | Exact safe-message allowlist. `defects-red.log` fails before fix; adapter regression passes after. |
| Permission/form UI could wait indefinitely | Five-minute timeout cancels turn and aborts pending UI; Stop/disconnect propagate cancellation. Red test in `defects-red.log`, green deterministic timer test. |
| Stop could wait indefinitely for native stdin write | Cancellation notification no longer blocks the bounded cleanup path; stalled-write and hung-close tests pass. |
| Native transport disconnect could leave approval pending | SDK connection abort finishes turn and cleans up child/UI; deterministic SDK-peer test passes. |
| Missing image capability was discovered after command acknowledgement | Initialize-only capability probe before send/queue mutation; coalesced for 60 seconds. Real artifact UI with unsupported fake ACP retains draft/chip. |
| Native auth exceptions could expose diagnostics in provider rows | Qoder-only generic status/install/login errors. `auth-red.log` fails before fix; `auth-hardening.log` passes after. |

The probe does not create/resume a session or send a prompt. Delivery checks
capability again. A cached error can delay retry for 60 seconds; a capability
change after acknowledgement is still a transcript error, not guaranteed draft
restoration. No compatibility or draft guarantees beyond these checks are made.

## Automated checks

All commands ran in `/Users/minhnc/Desktop/kanna`. Failed runs are retained,
not replaced by successful isolated runs.

| Command | Result | Log under evidence root |
| --- | --- | --- |
| `GIT_CONFIG_GLOBAL=/dev/null bun test` (baseline) | 3458 pass, 2 fail, 1 error; terminal foreground/idle timeouts | `full-baseline.log` |
| `GIT_CONFIG_GLOBAL=/dev/null bun test` (hardening source, before test split) | 3469 pass, 1 fail; combined Qoder image test timeout | `full-final-default.log` |
| `GIT_CONFIG_GLOBAL=/dev/null bun test` (final source/test split) | 3472 pass, 1 fail; Qoder steer timeout | `full-final-rerun.log` |
| `GIT_CONFIG_GLOBAL=/dev/null bun test --timeout 20000` (diagnostic) | 3472 pass, 1 fail; terminal foreground test's internal 5-second wait | `full-final-long-budget.log` |
| `GIT_CONFIG_GLOBAL=/dev/null bun test src/server/terminal-manager.test.ts` | 20 pass, 0 fail | `terminal-isolated.log` |
| `GIT_CONFIG_GLOBAL=/dev/null bun test src/server/agent.test.ts` | 115 pass, 0 fail | `agent-all-isolated.log` |
| Focused eight-file command below | 350 pass, 1 fail; Pi delegator/session test timeout | `final-focused.log` |
| Same focused command excluding `src/server/pi-agent.test.ts` | 331 pass, 0 fail | `final-focused-without-pi.log` |
| `GIT_CONFIG_GLOBAL=/dev/null bun test src/server/pi-agent.test.ts` | 20 pass, 0 fail | `final-pi-isolated.log` |
| `GIT_CONFIG_GLOBAL=/dev/null bun test src/server/chat-commands.test.ts src/client/components/chat-ui/ChatInput.test.ts` | 41 pass, 0 fail; 2 snapshots | `final-attachment-callers.log` |
| `bun run check` | Exit 0: typecheck and all configured production builds | `final-check.log` |

Focused eight-file command:

```sh
GIT_CONFIG_GLOBAL=/dev/null bun test \
  src/server/qoder-acp.test.ts src/server/provider-auth.test.ts \
  src/server/agent.test.ts src/server/codex-app-server.test.ts \
  src/server/cursor-cli.test.ts src/server/grok-cli.test.ts \
  src/server/pi-agent.test.ts src/server/resume-turns.test.ts
```

The successful partitioned final checks total **392 tests**, not a green full
suite. Claude shared-coordinator behavior and Codex/Cursor/Grok/Pi adapter
harnesses ran without logging into other providers. Their real-account behavior
was not tested. Test files/source did not change between the focused failure and
its successful partitioned runs. `final-source-hashes.json` identifies the
frozen Qoder revision; later report-only edits do not alter executable source.

Failures vary with run composition; isolated cases pass. Full runs also report
dangling-process cleanup and slower turns. Order/resource sensitivity is a
diagnosis lead, not a proven root cause. Terminal tests use a readiness string
also present in echoed commands (`terminal-manager.test.ts:95`, `:130`);
foreground process-group handling (`terminal-manager.ts:425`) warrants separate
investigation. Neither observation is claimed as a confirmed defect/fix here.
Orchestrator tests passed in these full runs. No terminal source was changed.

Build warnings are Vite's greater-than-500-kB chunk-size warnings, not type or
bundle errors. Bundle splitting was outside this change's scope.

## Verification matrix

| Case | Layer / result | Evidence and limit |
| --- | --- | --- |
| PNG/JPEG/static GIF/WebP; four mixed images; image-only; streaming; reload; image resume; queue/drain/steer | Prior real browser + backend + native CLI: 16 pass, 2 skipped, 0 fail | `/tmp/kanna-qoder-real-ui-report.md`; predates this hardening batch, not a replacement for current tests. |
| Unsupported image capability retains draft and attachment; retry after backend restart | Current artifact browser/backend + fake ACP unsupported, then real native PNG: pass | `evidence/stable-01-unsupported-capability-preserves-draft.png` through `stable-03-real-native-png-response.png`. Native reply identifies red left/blue right. |
| Active-turn backend shutdown and recovery | Current artifact browser/backend + native: pass | `stable-04-active-before-shutdown.png`, `stable-05-after-restart-resume.png`, `package-safe-transcript-summary.json`: 2 user prompts, 2 final assistant rows, 2 success results, 1 interrupted row, 3 session initializations; no duplicated user prompt. Recovery continuation is text-only. |
| One-time allow, deny, cancel | Current live native adapter: pass | `live-permissions.log`: exactly one request per case; allow writes only disposable expected content, deny/cancel leave file absent; all four children exited. |
| Permission timeout, unrecognized answers, stalled cancel write, exit/disconnect cleanup | SDK peers / deterministic unit: pass | `qoder-acp.test.ts`; timeout clock is controlled, not a five-minute live wait. |
| Exact 20 MiB, below boundary, one byte over; actual read size | Reader + SDK unit: pass | Four signature-valid padded PNG buffers, bounded reads, rejection before spawn. Not proof a live model decodes 20 MiB of images. |
| Signature/MIME/metadata mismatch, missing/empty file, traversal, symlink escape | Unit: pass | Existing attachment helper and adapter validation tests. Local plain-file-reference behavior and other-provider attachment behavior retained. |
| Animated GIF | Byte-preservation unit: pass; live interpretation untested | Original two-frame GIF bytes forwarded unchanged. No animation/frame-understanding claim. Static GIF alone was live-tested. |
| Queued upload disappears; rejected steer; recovery and retry | Current installed artifact WS/upload API + controlled fake ACP: pass | `package-api-queue-check.log`, `package-api-queue-result.json`: queue retained, original attachment reference retained, exactly one queued user prompt after explicit retry; no tools. Not browser/native vision evidence. |
| Missing native session | Live adapter: pass | `live-expired-session.log`: generic failure, no replacement session or reply, child exited. This does not simulate account expiry. |
| Native process/network/session errors | Unit exit/error/startup checks: pass; real network outage and expired account: not tested | A later native browser queue attempt hit `Qoder ACP session startup timed out.`; no successful queue evidence from that attempt, root cause unknown. |
| Fake stdout EOF against packaged backend | Not verified | `package-api-check.log` and `package-api-check-rerun.log` time out at disconnect after queue checks; two EOF injection methods were unreliable. SDK-peer disconnect tests are green but do not make these attempts pass. |
| CLI discovery, safe status, login URL parsing, updater target | Unit + isolated fake executable: pass | `fake-auth-flow.log` verifies exact throwaway executable target and fake login/logout transitions; native status confirms logged-in boolean only. No real logout, credential-changing login completion or actual CLI updater/installer. |

Native permission harness previews concatenate streaming and persisted text;
repeated prefixes there are a harness artifact, not transcript-duplication
evidence. Assertions use filesystem state, request counts and turn outcomes.

## Actual packaged runtime

Commands executed with isolated temporary paths:

```sh
bun pm pack --destination /tmp/kanna-qoder-stable-jFGebc/package/artifact
# From the temporary install directory, whose manifest depends on that tarball:
bun install --ignore-scripts
# Temporary installation's bin; never the installed user service:
./node_modules/.bin/kanna --version
./node_modules/.bin/kanna --host 127.0.0.1 --port 62471 \
  --strict-port --no-open --no-cloud
```

Artifact: `package/artifact/kanna-code-0.89.1.tgz`, version **0.89.1** unchanged.
SHA-256:
`568dbc3a657ddd7d8541c52cbca488de9cf33f7e2f47746bd9986419e006d9cc`.
Actual fresh dependency installation used the tarball, not a repository
`node_modules` link. `--ignore-scripts` limits lifecycle-script coverage.
`artifact-server-comparison.json` confirms installed server bundle bytes match
the final rebuilt server. `package-pack.log`, `package-install.log`, and
`package-version.log` record the operations.

HOME/data/config/cache/project were temporary; analytics, update checks and
cloud were disabled. `KANNA_CLI_CHILD_COMMAND` pinned the artifact's own CLI,
avoiding accidental launch of the installed service from PATH. A wrapper let
only the native Qoder process use its existing login; no auth material was
copied. Built-in tools/settings sources were disabled for image/browser turns.

Supervisor/backend PID pairs: `97848/97849`, `3037/3038`, `3791/3796`,
`18109/18110`. Final supervisor/backend and all 18 recorded wrapper/fake child
PIDs exited. Port **62471 is closed**. Installed listener **3210 / PID 23613**
remained unchanged. Disposable install, project, data/config/cache and wrapper
directories were removed; artifact and evidence retained (`cleanup.json`).

Chrome requested remote-debugging consent late in QA; the local approval helper
was unavailable. Final QA tab closure and focus-emulation reset could not be
confirmed. No other tabs were touched or Chrome processes killed. This limits
remaining browser verification/cleanup, not the completed filesystem/process
cleanup. No user action is being represented as completed.

## Release blockers and limits

- Resolve full-suite/order-sensitive timeouts on the integrated revision; do
  not equate partitioned passes with a stable full-suite run.
- Reproduce/investigate native startup timeout and complete blocked browser
  follow-up/own-tab cleanup after consent becomes available.
- Real network loss, expired authentication, credential-changing login/logout,
  actual Qoder installation/update, other OSes/CLI versions and animation
  interpretation remain untested. No other-provider live-account claims.
- Image capability cache/race and signature-only validation limits remain as
  documented in `qoder.md`. Preserve transcript references on delivery errors.
- Qoder forks, usage-limit feed, Kanna tools bridge/delegation and skill
  discovery remain unsupported. Native history integration is separate work.

## Rollback policy (not executed)

1. Stop only the deployment the operator intends to replace. Do not stop an
   unrelated installed service or delete native Qoder session/auth files.
2. Back up the complete matching Kanna data/profile directory, including chat
   logs, snapshots, transcripts, payloads, uploads/media and configuration.
   Preserve the original untouched backup; do not publish it as QA evidence.
3. Install the previous known-good artifact into a separate prefix and start
   with an explicit intended profile only after backup. Keep the new artifact
   available for recovery. Never merge test data into the real profile.
4. An older version may not understand Qoder rows or new schemas. Verify read
   compatibility against a backup copy before switching. Keep chats and image
   files; hiding an unsupported provider is safer than deleting its history.

These are rollback safeguards, not evidence that a production rollback or
schema downgrade was tested.

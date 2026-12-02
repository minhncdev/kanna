# Native project conversations and resume

December 2, 2026. **Task 2 code and tests integrated for Codex, Claude and Qoder;
user-level closure is NOT achieved. Authenticated native resume and UI E2E
remain unverified. This is a local checkpoint, not a release approval.**

## Current behavior

- Entering a project refreshes native metadata; changing active project also
  requests a refresh. Sidebar offers **Refresh native histories**. Existing Kanna
  rows remain; native rows carry a colored provider badge (Codex, Claude,
  Qoder) and open a bounded read-only preview.
- Native IDs include provider, canonical store scope and native session ID.
  Existing Kanna mappings suppress duplicate rows. No eager transcript copy,
  provider-store repair, unread/completion event or persistent Kanna chat is
  caused by listing or reading.
- Codex uses initialized read-only app-server probes: indexed `thread/list`
  with exact canonical cwd, `useStateDbOnly:true`, explicit provider/source
  filters; `thread/read(includeTurns:false)` and paged `thread/turns/list`.
  Reader probes never start/resume threads. Each probe has a 15-second timeout
  and a 16 MiB combined output ceiling.
- Claude uses installed Agent SDK list/read APIs, `includeWorktrees:false`,
  `includeProgrammatic:true`, exact canonical cwd and SDK parent-chain handling.
  Source size is limited to 32 MiB because the SDK hydrates before slicing.
- Qoder reads bounded CLI JSONL histories under `QODER_CONFIG_DIR` or
  `~/.qoder/projects`; respects parent chains, active leaf and custom titles.
  Desktop-only Qoder stores are not covered.

## Resume (adoption)

- `NativeHistoryService` is constructed with
  `resumeProviders: ["codex", "claude", "qoder"]` in the production router.
  Per-provider enablement remains available so a provider can be withdrawn
  without disabling the others.
- The preview footer requires an explicit **"I stopped this session in its
  native app"** confirmation, then adopts the native session as a Kanna chat.
  Adoption is atomic and idempotent; the transcript stays in the provider's
  store and the Kanna chat starts empty.
- Before every send, queued-message drain and turn start,
  `assertNativeResumeIdentity` revalidates provider, session token, absence of
  a fork token, canonical project path, configured store realpath and the hashed
  native ID. A moved store or project fails before any provider process or
  queue mutation.
- Each provider fails closed:
  - Codex: `strictResume:true` rejects missing identity, a recoverable resume
    fallback, a different returned thread or a mismatched live context.
  - Claude: the SDK receives the native session token; lost-session recovery is
    skipped for imported chats, and `setSessionToken` rejects any returned ID
    that differs from the adopted one.
  - Qoder: ACP `resume`/`loadSession` must be advertised by the live CLI; a
    missing capability, failed resume or different session ID aborts the turn.
- A queued native message is verified before it is removed from the queue, so
  an identity change retains the user's text instead of dropping it.

## Limits

- External native writers cannot be detected reliably. Resume is offered only
  after the user confirms the native session is stopped; confirmation is not
  proof. An active-writer error must fail rather than create a new session.
- Archived Codex sessions and raw legacy Codex rollout rows stay read-only.
- Metadata is bounded at 20,000 sessions/provider. Raw records/pages are bounded
  at 256 KiB/2 MiB, 250 records/page; Codex full turns at 250 items each.
  Over-limit content is not claimed complete.
- No Cursor/Grok/Pi history import.
- This integrated revision has synthetic provider tests and browser-independent
  server tests only. Authenticated Claude/Qoder resume against real provider
  accounts, real-device PWA behavior and visual badge contrast were not
  re-verified here.

## Evidence (this revision)

```sh
bun test src/server/native-history.test.ts \
  src/server/native-history-service.test.ts \
  src/server/native-history-resume.test.ts \
  src/client/components/chat-ui/sidebar/NativeProviderBadge.test.tsx
bun run check
bun test
```

- Focused native history: **47 pass, 0 fail, 227 assertions** across 4 files.
- `bun run check`: exit 0 (typecheck, client/export/demo/server builds).
- Full suite: **3552 pass, 0 fail, 11,226 assertions**, 258 files.
- Tests use synthetic stores, fake Codex app-server processes and a synthetic
  Claude SDK parent chain. No authenticated native resume, real browser layout
  or provider-store mutation is implied.

Source identities:

| File | SHA-256 |
| --- | --- |
| `src/server/native-history.ts` | `b5e8a2986118e474346226a3c0f7b1651b118cbcc6a6b42be100f8cd1ef600aa` |
| `src/server/native-history-service.ts` | `2f2706b76278008335101ae2826bff684ceb8d76c4e79e64975844e268a7b8b1` |
| `src/server/ws-router.ts` | `c6ccaf76c63d13262c21c788f7b7cee59bae2aa7a657393bf92dfae219543b1d` |
| `src/server/agent.ts` | `79f5ffa22974ef2692871cdab04bae6056da1cae0e1d4fc92a4db780e31f6dff` |
| `src/server/native-history-service.test.ts` | `526aad354d24a8c421e1d0b2985bf7781dd4c8c3ba2afb9ae37949ee46727bd6` |
| `src/server/native-history-resume.test.ts` | `c56f51109ee4ec88d7b61283ee53957beb624ba8e54786e43ffcf599d5f65599` |

No commit/push/install-over/global config change or installed backend restart.
Qoder Task 1 and PWA Task 3 changes remain owned by their existing work streams.

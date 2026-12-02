import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { canonicalNativeProject, ClaudeNativeHistory, CodexNativeHistory, NativeHistoryCatalog, nativeHistoryIdentity, parseNativeHistory } from "./native-history"

const temporary: string[] = []
afterEach(async () => { for (const dir of temporary.splice(0)) await rm(dir, { recursive: true, force: true }) })

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "kanna-native-history-"))
  temporary.push(root)
  const project = path.join(root, "work", "same-name")
  await mkdir(project, { recursive: true })
  const cwd = await canonicalNativeProject(project)
  return { root, project, cwd }
}

async function jsonl(file: string, rows: unknown[]) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n")
}

function records(rows: Record<string, unknown>[]) { return rows.map((value, offset) => ({ value, offset })) }

describe("native history parsers", () => {
  test("Codex response items preserve roles, tools, timestamps, stable identities without event duplicates", () => {
    const entries = parseNativeHistory("codex", records([
      { timestamp: "2026-12-01T01:00:00Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Inspect" }, { type: "input_image", image_url: "data:image/png;base64,PRIVATE" }] } },
      { type: "event_msg", payload: { type: "user_message", message: "Inspect" } },
      { type: "response_item", payload: { type: "function_call", call_id: "call", name: "exec_command", arguments: '{"cmd":"pwd"}' } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "call", output: "fixture output" } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done" }] } },
    ]), "session", 17)
    expect(entries.map((entry) => entry.kind)).toEqual(["user_prompt", "tool_call", "tool_result", "assistant_text"])
    expect(entries[0]?.createdAt).toBe(Date.parse("2026-12-01T01:00:00Z"))
    expect(entries[1]?.createdAt).toBe(17)
    expect(entries[0]?._id).toBe("session:0:0")
    expect(JSON.stringify(entries)).not.toContain("PRIVATE")
  })

  test("Claude text and tools omit image bodies and sidechains", () => {
    const entries = parseNativeHistory("claude", records([
      { type: "user", message: { content: "Question" } },
      { type: "assistant", message: { content: [{ type: "text", text: "Answer" }, { type: "tool_use", id: "read", name: "Read", input: { file_path: "/fixture/file", image: "PRIVATE" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "read", content: [{ type: "text", text: "Contents" }, { type: "image", source: { data: "PRIVATE" } }] }] } },
      { type: "assistant", isSidechain: true, message: { content: "Subagent is not main conversation" } },
    ]), "claude-session")
    expect(entries.map((entry) => entry.kind)).toEqual(["user_prompt", "assistant_text", "tool_call", "tool_result"])
    expect(JSON.stringify(entries)).not.toContain("PRIVATE")
    expect(JSON.stringify(entries)).not.toContain("Subagent")
  })

  test("Qoder message records preserve same session identity", () => {
    expect(parseNativeHistory("qoder", records([{ type: "user", message: { content: "Native Qoder" } }]), "qoder-session"))
      .toEqual([{ _id: "qoder-session:0:0", createdAt: 0, kind: "user_prompt", content: "Native Qoder" }])
  })

  test("malformed tool arguments remain readable, not fatal", () => {
    const entries = parseNativeHistory("codex", records([{ type: "response_item", payload: { type: "function_call", name: "unknown", call_id: "c", arguments: "{" } }]), "s")
    expect(entries[0]?.kind).toBe("tool_call")
  })

  test("nested tool inputs remain usable without image or credential payloads", () => {
    const [entry] = parseNativeHistory("claude", records([{ type: "assistant", message: { content: [{ type: "tool_use", id: "todos", name: "TodoWrite", input: {
      todos: [{ content: "Preserve nested tool", status: "pending", activeForm: "Preserving" }], authorization: "PRIVATE",
    } }] } }]), "s")
    expect(entry?.kind === "tool_call" && entry.tool.input).toEqual({ todos: [{ content: "Preserve nested tool", status: "pending", activeForm: "Preserving" }] })
    expect(JSON.stringify(entry)).not.toContain("PRIVATE")
  })
})

describe("native history catalog", () => {
  test("canonical project matching keeps worktrees and same folder names separate", async () => {
    const { root, project, cwd } = await fixture()
    const other = path.join(root, "elsewhere", "same-name")
    const worktree = path.join(root, "worktree")
    await mkdir(other, { recursive: true })
    await mkdir(worktree)
    const store = path.join(root, "codex")
    for (const [id, dir] of [["correct", cwd], ["other", other], ["worktree", worktree], ["relative", "./same-name"]]) {
      await jsonl(path.join(store, "sessions", "2026", "12", "01", `${id}.jsonl`), [{ type: "session_meta", payload: { id, cwd: dir } }])
    }
    const alias = path.join(root, "alias")
    await symlink(project, alias)
    const catalog = new NativeHistoryCatalog({ codex: store })
    expect((await catalog.scan(alias)).map((entry) => entry.sessionId)).toEqual(["correct"])
    expect((await catalog.scan(other)).map((entry) => entry.sessionId)).toEqual(["other"])
    await expect(canonicalNativeProject("relative")).rejects.toThrow("absolute")
  })

  test("identity includes provider and store; scan is idempotent; existing Kanna mapping hides duplicates", async () => {
    const { root, cwd } = await fixture()
    const codex = path.join(root, "codex")
    const qoder = path.join(root, "qoder")
    await jsonl(path.join(codex, "sessions", "s.jsonl"), [{ type: "session_meta", payload: { id: "same", cwd } }])
    await jsonl(path.join(qoder, "projects", "encoded", "s.jsonl"), [{ type: "user", sessionId: "same", cwd, message: { content: "Fixture title" } }])
    const catalog = new NativeHistoryCatalog({ codex, qoder })
    const first = await catalog.scan(cwd)
    expect(first).toHaveLength(2)
    expect(new Set(first.map((entry) => entry.id)).size).toBe(2)
    expect((await catalog.scan(cwd)).map((entry) => entry.id)).toEqual(first.map((entry) => entry.id))
    expect(await catalog.scan(cwd, [{ provider: "codex", sessionToken: "same" }])).toHaveLength(1)
    expect(await catalog.scan(cwd, [{ provider: "codex", sessionToken: "same", storeScope: "different" }])).toHaveLength(2)
    expect(nativeHistoryIdentity("codex", "/store-a", "same")).not.toBe(nativeHistoryIdentity("codex", "/store-b", "same"))
  })

  test("scan does not parse full content; lazy read leaves native source untouched and handles partial JSONL", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "codex")
    const file = path.join(store, "sessions", "s.jsonl")
    await jsonl(file, [
      { type: "session_meta", timestamp: "2026-12-01T00:00:00Z", payload: { id: "session", cwd, model_provider: "openai" } },
      { type: "turn_context", payload: { model: "fixture-model" } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixture transcript" }] } },
    ])
    await writeFile(file, (await readFile(file, "utf8")) + '{"partial":')
    const original = await readFile(file)
    const catalog = new NativeHistoryCatalog({ codex: store })
    const [summary] = await catalog.scan(cwd)
    expect(summary?.model).toBe("fixture-model")
    expect(summary?.modelProvider).toBe("openai")
    expect(summary?.resume).toBe("read-only")
    expect(summary).not.toHaveProperty("entries")
    const page = await catalog.read(cwd, summary!.id)
    expect(page.entries).toHaveLength(1)
    expect(page.warnings).toHaveLength(1)
    expect(await readFile(file)).toEqual(original)
    await expect(catalog.read(cwd, file)).rejects.toThrow("catalog")
    await expect(catalog.read(cwd, summary!.id, -1)).rejects.toThrow("page")
  })

  test("rejects symlink escape on scan and after discovery; removed source is recoverable", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "codex")
    const file = path.join(store, "sessions", "s.jsonl")
    const outside = path.join(root, "outside.jsonl")
    await jsonl(file, [{ type: "session_meta", payload: { id: "session", cwd } }])
    await jsonl(outside, [{ type: "session_meta", payload: { id: "outside", cwd } }])
    await symlink(outside, path.join(store, "sessions", "escape.jsonl"))
    const catalog = new NativeHistoryCatalog({ codex: store })
    const list = await catalog.scan(cwd)
    expect(list).toHaveLength(1)
    await rm(file)
    await symlink(outside, file)
    await expect(catalog.read(cwd, list[0]!.id)).rejects.toThrow("outside")
    expect(await catalog.scan(cwd)).toEqual([])
  })

  test("large histories page backward without copying transcript or duplicate entries", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "codex")
    const file = path.join(store, "sessions", "s.jsonl")
    await jsonl(file, [
      { type: "session_meta", payload: { id: "large", cwd } },
      ...Array.from({ length: 75 }, (_, i) => ({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `${i}:` + "x".repeat(40_000) }] } })),
    ])
    const catalog = new NativeHistoryCatalog({ codex: store })
    const [summary] = await catalog.scan(cwd)
    const last = await catalog.read(cwd, summary!.id)
    expect(last.before).not.toBeNull()
    const older = await catalog.read(cwd, summary!.id, last.before!)
    expect(older.before).toBeNull()
    const ids = [...older.entries, ...last.entries].map((entry) => entry._id)
    expect(ids).toHaveLength(75)
    expect(new Set(ids).size).toBe(75)
  })

  test("Qoder verified record shape supports explicit active leaf, title and branch selection", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "qoder")
    await jsonl(path.join(store, "projects", "encoded", "s.jsonl"), [
      { type: "user", uuid: "u", parentUuid: null, sessionId: "qoder-session", cwd, timestamp: "2026-12-01T00:00:00Z", message: { role: "user", content: "Start" } },
      { type: "assistant", uuid: "a", parentUuid: "u", sessionId: "qoder-session", cwd, timestamp: "2026-12-01T00:00:01Z", message: { role: "assistant", model: "native-model", content: [{ type: "text", text: "Chosen branch" }] } },
      { type: "assistant", uuid: "b", parentUuid: "u", sessionId: "qoder-session", cwd, timestamp: "2026-12-01T00:00:02Z", message: { role: "assistant", content: "Discarded branch" } },
      { type: "active-leaf", sessionId: "qoder-session", leafUuid: "a", explicit: true, timestamp: 1 },
      { type: "ai-title", sessionId: "qoder-session", aiTitle: "Native fixture title" },
    ])
    const catalog = new NativeHistoryCatalog({ qoder: store })
    const [summary] = await catalog.scan(cwd)
    expect(summary?.title).toBe("Native fixture title")
    expect(summary?.model).toBe("native-model")
    const page = await catalog.read(cwd, summary!.id)
    expect(page.entries.map((entry) => entry.kind === "assistant_text" ? entry.text : entry.kind === "user_prompt" ? entry.content : entry.kind)).toEqual(["Start", "Chosen branch"])
  })

  test("Qoder chain discards stale branches and reports missing parents", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "qoder")
    const file = path.join(store, "projects", "encoded", "s.jsonl")
    await jsonl(file, [
      { type: "user", uuid: "u", parentUuid: "missing", sessionId: "s", cwd, message: { content: "Start" } },
      { type: "assistant", uuid: "a", parentUuid: "u", message: { content: "Discarded branch" } },
      { type: "assistant", uuid: "b", parentUuid: "u", message: { content: "Current branch" } },
    ])
    const catalog = new NativeHistoryCatalog({ qoder: store })
    const [summary] = await catalog.scan(cwd)
    const page = await catalog.read(cwd, summary!.id)
    expect(JSON.stringify(page.entries)).toContain("Current branch")
    expect(JSON.stringify(page.entries)).not.toContain("Discarded branch")
    expect(page.warnings).toEqual(["Native conversation has a missing parent record; only its recoverable chain is shown."])
    await jsonl(file, [{ type: "user", sessionId: "different", cwd, message: { content: "Replaced" } }])
    await expect(catalog.read(cwd, summary!.id)).rejects.toThrow("identity changed")
  })

  test("Qoder older pages do not resurrect stale branches after reaching chain root", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "qoder")
    await jsonl(path.join(store, "projects", "encoded", "s.jsonl"), [
      ...Array.from({ length: 260 }, (_, i) => ({ type: "user", uuid: `stale-${i}`, parentUuid: null, cwd, sessionId: "s", message: { content: "Stale branch" } })),
      { type: "user", uuid: "current", parentUuid: null, cwd, sessionId: "s", message: { content: "Current root" } },
      { type: "assistant", uuid: "answer", parentUuid: "current", message: { content: "Current answer" } },
      ...Array.from({ length: 248 }, () => ({ type: "last-prompt", sessionId: "s", lastPrompt: "Current root" })),
    ])
    const catalog = new NativeHistoryCatalog({ qoder: store })
    const [summary] = await catalog.scan(cwd)
    let page = await catalog.read(cwd, summary!.id)
    expect(page.entries).toHaveLength(2)
    expect(page.before).not.toBeNull()
    while (page.before !== null) {
      page = await catalog.read(cwd, summary!.id, page.before)
      expect(page.entries).toEqual([])
    }
  })

  test("Qoder explicit empty active leaf stays empty across older pages", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "qoder")
    await jsonl(path.join(store, "projects", "encoded", "s.jsonl"), [
      ...Array.from({ length: 300 }, (_, i) => ({ type: "user", uuid: `old-${i}`, parentUuid: null, cwd, sessionId: "s", message: { content: "Old branch" } })),
      { type: "active-leaf", leafUuid: null },
    ])
    const catalog = new NativeHistoryCatalog({ qoder: store })
    const [summary] = await catalog.scan(cwd)
    const last = await catalog.read(cwd, summary!.id)
    expect(last.entries).toEqual([])
    expect(last.before).not.toBeNull()
    expect((await catalog.read(cwd, summary!.id, last.before!)).entries).toEqual([])
  })

  test("Qoder custom title survives later automatic titles and uses latest custom rename", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "qoder")
    await jsonl(path.join(store, "projects", "encoded", "s.jsonl"), [
      { type: "user", cwd, sessionId: "s", message: { content: "Initial prompt" } },
      { type: "custom-title", customTitle: "First rename" },
      { type: "custom-title", customTitle: "Chosen title" },
      { type: "ai-title", aiTitle: "Later automatic title" },
      { type: "summary", summary: "Later summary" },
    ])
    const [summary] = await new NativeHistoryCatalog({ qoder: store }).scan(cwd)
    expect(summary?.title).toBe("Chosen title")
  })

  test("Codex native session index supplies title without copying conversation", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "codex")
    await jsonl(path.join(store, "sessions", "s.jsonl"), [{ type: "session_meta", payload: { id: "s", cwd } }])
    await jsonl(path.join(store, "session_index.jsonl"), [{ id: "s", thread_name: "Native Codex title", updated_at: "2099-01-01T00:00:00Z" }])
    const [summary] = await new NativeHistoryCatalog({ codex: store }).scan(cwd)
    expect(summary?.title).toBe("Native Codex title")
    expect(summary?.updatedAt).toBe(Date.parse("2099-01-01T00:00:00Z"))
  })

  test("external writes invalidate native pages rather than mixing transcript revisions", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "qoder")
    const file = path.join(store, "projects", "encoded", "s.jsonl")
    await jsonl(file, Array.from({ length: 300 }, (_, i) => ({ type: "user", cwd, sessionId: "s", message: { content: `Fixture ${i}` } })))
    const catalog = new NativeHistoryCatalog({ qoder: store })
    const [summary] = await catalog.scan(cwd)
    const page = await catalog.read(cwd, summary!.id)
    expect(page.entries).toHaveLength(250)
    expect(page.before).not.toBeNull()
    await writeFile(file, (await readFile(file, "utf8")) + JSON.stringify({ type: "user", cwd, sessionId: "s", message: { content: "External change" } }) + "\n")
    await expect(catalog.read(cwd, summary!.id, page.before!)).rejects.toThrow("changed")
  })

  test("oversized native records remain bounded and pagination makes forward progress", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "codex")
    await jsonl(path.join(store, "sessions", "s.jsonl"), [
      { type: "session_meta", payload: { id: "s", cwd } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "x".repeat(5 * 1024 * 1024) }] } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Recoverable tail" }] } },
    ])
    const catalog = new NativeHistoryCatalog({ codex: store })
    const [summary] = await catalog.scan(cwd)
    let page = await catalog.read(cwd, summary!.id)
    expect(JSON.stringify(page.entries)).toContain("Recoverable tail")
    let count = 0
    while (page.before !== null && count++ < 5) {
      const before = page.before
      page = await catalog.read(cwd, summary!.id, before)
      expect(page.before === null || page.before < before).toBe(true)
    }
    expect(page.before).toBeNull()
    expect(count).toBeLessThan(5)
  })
})

describe("Claude SDK native history", () => {
  test("metadata first; exact canonical cwd; SDK handles chain; timestamp and native model retained", async () => {
    const { root, cwd } = await fixture()
    const other = path.join(root, "worktree")
    await mkdir(other)
    const calls: unknown[] = []
    const info = { sessionId: "fixture-session", summary: "Native title", cwd, lastModified: 20, createdAt: 10, fileSize: 500 }
    const sdk = {
      async listSessions(options: unknown) { calls.push(["list", options]); return [info, { ...info, sessionId: "worktree", cwd: other }] },
      async getSessionInfo(id: string, options: unknown) { calls.push(["info", id, options]); return info },
      async getSessionMessages(id: string, options: unknown) { calls.push(["messages", id, options]); return [{
        type: "assistant" as const, uuid: "native-message", session_id: info.sessionId, parent_tool_use_id: null, parent_agent_id: null,
        timestamp: "2026-12-01T01:02:03Z", message: { model: "actual-native-model", content: [{ type: "text", text: "SDK-resolved chain" }] },
      }] },
    }
    const history = new ClaudeNativeHistory(async () => sdk, root)
    const listed = await history.list(cwd)
    expect(listed.sessions).toHaveLength(1)
    expect(calls).toEqual([["list", { dir: cwd, limit: 100, offset: 0, includeWorktrees: false, includeProgrammatic: true }]])
    const page = await history.read(cwd, listed.sessions[0]!.id)
    expect(page.entries[0]).toEqual({ _id: "fixture-session:native-message:0", kind: "assistant_text", text: "SDK-resolved chain", createdAt: Date.parse("2026-12-01T01:02:03Z") })
    expect(page.warnings).toEqual([])
    expect(page.model).toBe("actual-native-model")
    expect(calls).toContainEqual(["messages", "fixture-session", { dir: cwd, limit: 100, offset: 0, includeSystemMessages: true }])
    await expect(history.read(other, listed.sessions[0]!.id)).rejects.toThrow("catalog")
  })

  test("SDK read errors, changed session and oversized history fail without inventing sessions", async () => {
    const { root, cwd } = await fixture()
    const info = { sessionId: "s", summary: "Native", cwd, lastModified: 10, fileSize: 1 }
    const sdk = {
      async listSessions() { return [info] }, async getSessionInfo() { return info },
      async getSessionMessages(): Promise<never> { throw new Error("PRIVATE provider details") },
    }
    const history = new ClaudeNativeHistory(async () => sdk, root)
    const { sessions } = await history.list(cwd)
    await expect(history.read(cwd, sessions[0]!.id)).rejects.toThrow("No new session was created")
    info.fileSize = 64 * 1024 * 1024
    await expect(history.read(cwd, sessions[0]!.id)).rejects.toThrow("bounded SDK reader")
    info.fileSize = 1
    await expect(history.read(cwd, sessions[0]!.id, "100:0:0")).rejects.toThrow("changed")
    await expect(history.list(cwd, { limit: 1000 })).rejects.toThrow("Invalid")
  })

  test("installed SDK reads only synthetic local history and resolves parent chain", async () => {
    const { root, cwd } = await fixture()
    const store = path.join(root, "claude")
    const sessionId = "85caf911-dc4a-4393-a0ae-761cd403bfe1"
    const record = (type: string, uuid: string, parentUuid: string | null, content: string) => ({
      type, uuid, parentUuid, isSidechain: false, sessionId, cwd, version: "fixture", userType: "external", timestamp: "2026-12-01T01:02:03Z",
      message: { role: type, ...(type === "assistant" ? { model: "fixture-native-model" } : {}), content: type === "user" ? content : [{ type: "text", text: content }] },
    })
    await jsonl(path.join(store, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`), [
      record("user", "u", null, "Synthetic user prompt"), record("assistant", "a", "u", "Old branch"), record("assistant", "b", "u", "Current branch"),
    ])
    const script = `import { ClaudeNativeHistory } from ${JSON.stringify(path.join(import.meta.dir, "native-history.ts"))};
      const history = new ClaudeNativeHistory();
      const listed = await history.list(${JSON.stringify(cwd)});
      const page = listed.sessions[0] ? await history.read(${JSON.stringify(cwd)}, listed.sessions[0].id) : null;
      console.log(JSON.stringify({ listed, page }));`
    const child = Bun.spawnSync([process.execPath, "-e", script], { cwd: root, env: { ...process.env, CLAUDE_CONFIG_DIR: store }, stdout: "pipe", stderr: "pipe", timeout: 10_000 })
    expect(child.exitCode).toBe(0)
    const result = JSON.parse(child.stdout.toString())
    expect(result.listed.sessions).toHaveLength(1)
    expect(result.page.entries.map((entry: { kind: string; content?: string; text?: string }) => entry.content ?? entry.text)).toEqual(["Synthetic user prompt", "Current branch"])
    expect(result.page.model).toBe("fixture-native-model")
    expect(result.page.warnings).toEqual([])
  })
})

describe("Codex indexed API native history", () => {
  test("metadata listing explicitly avoids rollout repair and provider/source defaults", async () => {
    const { root, cwd } = await fixture()
    const other = path.join(root, "other")
    await mkdir(other)
    const calls: unknown[] = []
    const history = new CodexNativeHistory(async (method, params) => {
      calls.push([method, params])
      return { data: [
        { id: "native", cwd, name: "Native title", createdAt: 10, updatedAt: 20, model: "actual", modelProvider: "third-party", status: { type: "notLoaded" } },
        { id: "busy", cwd, createdAt: 11, updatedAt: 21, status: { type: "active", activeFlags: [] } },
        { id: "other", cwd: other, createdAt: 1, updatedAt: 2 },
      ], nextCursor: "next" }
    }, root)
    const result = await history.list(cwd)
    expect(result.sessions.map((session) => session.sessionId)).toEqual(["native", "busy"])
    expect(result.sessions[0]?.modelProvider).toBe("third-party")
    expect(result.sessions[0]?.createdAt).toBe(10_000)
    expect(result.sessions[1]?.resume).toBe("read-only")
    expect(calls).toEqual([["thread/list", {
      cwd, cursor: null, limit: 100, sortKey: "updated_at", sortDirection: "desc", useStateDbOnly: true, modelProviders: [],
      sourceKinds: ["cli", "vscode", "exec", "appServer", "subAgent", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "unknown"], archived: false,
    }]])
    expect(result.nextCursor).toBe("next")
  })

  test("lazy turn paging preserves native timestamps/roles/tools; never invokes start or resume", async () => {
    const { root, cwd } = await fixture()
    const methods: string[] = []
    const thread = { id: "native", cwd, name: "Native", createdAt: 10, updatedAt: 20, model: "actual", modelProvider: "openai", status: { type: "notLoaded" } }
    const history = new CodexNativeHistory(async (method, params) => {
      methods.push(method)
      if (method === "thread/list") return { data: [thread], nextCursor: null }
      if (method === "thread/read") { expect(params.includeTurns).toBe(false); return { thread } }
      expect(params).toEqual({ threadId: "native", cursor: null, limit: 5, sortDirection: "desc", itemsView: "full" })
      return { data: [{ id: "t", startedAt: 11, itemsView: "full", items: [
        { id: "u", type: "userMessage", startedAtMs: 11_000, content: [{ type: "text", text: "Question" }] },
        { id: "tool", type: "commandExecution", startedAtMs: 12_000, completedAtMs: 12_100, command: "pwd", aggregatedOutput: "fixture", status: "completed", exitCode: 0 },
        { id: "a", type: "agentMessage", startedAtMs: 13_000, text: "Answer" },
      ] }], nextCursor: "older" }
    }, root)
    const { sessions } = await history.list(cwd)
    expect(methods).toEqual(["thread/list"])
    const page = await history.read(cwd, sessions[0]!.id)
    expect(page.entries.map((entry) => entry.kind)).toEqual(["user_prompt", "tool_call", "tool_result", "assistant_text"])
    expect(page.entries.map((entry) => entry.createdAt)).toEqual([11_000, 12_000, 12_100, 13_000])
    expect(page.nextCursor).toBe("older")
    expect(page.model).toBe("actual")
    expect(methods).toEqual(["thread/list", "thread/read", "thread/turns/list"])
  })

  test("API listing/read failures sanitize provider errors and cannot invent empty sessions", async () => {
    const { root, cwd } = await fixture()
    const methods: string[] = []
    const history = new CodexNativeHistory(async (method) => {
      methods.push(method)
      if (method === "thread/list") return { data: [{ id: "native", cwd, createdAt: 1, updatedAt: 2 }], nextCursor: null }
      throw new Error("PRIVATE provider details")
    }, root)
    const { sessions } = await history.list(cwd)
    await expect(history.read(cwd, sessions[0]!.id)).rejects.toThrow("No session was started or resumed")
    expect(methods).toEqual(["thread/list", "thread/read"])
    const unavailable = new CodexNativeHistory(async () => { throw new Error("PRIVATE") }, root)
    await expect(unavailable.list(cwd)).rejects.toThrow("No rollout repair or new session was requested")
  })

  test("native activity starting after listing makes opened transcript explicitly read-only", async () => {
    const { root, cwd } = await fixture()
    const thread = { id: "native", cwd, createdAt: 1, updatedAt: 2, status: { type: "notLoaded" } }
    const history = new CodexNativeHistory(async (method) => {
      if (method === "thread/list") return { data: [thread], nextCursor: null }
      if (method === "thread/read") return { thread: { ...thread, status: { type: "active", activeFlags: [] } } }
      return { data: [], nextCursor: null }
    }, root)
    const { sessions } = await history.list(cwd)
    const page = await history.read(cwd, sessions[0]!.id)
    expect(page.readOnlyReason).toContain("active")
  })
})

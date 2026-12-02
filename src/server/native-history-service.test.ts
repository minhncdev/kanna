import { afterEach, expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { EventStore } from "./event-store"
import { ClaudeNativeHistory, CodexNativeHistory, NativeHistoryCatalog, canonicalNativeProject, nativeHistoryIdentity } from "./native-history"
import { NativeHistoryService } from "./native-history-service"
import { deriveSidebarData } from "./read-models"
import { AgentCoordinator } from "./agent"

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

async function setup(options: { active?: boolean; failRead?: boolean; resumeEnabled?: boolean; resumeProviders?: Array<"codex" | "claude" | "qoder"> } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "kanna-native-service-")); dirs.push(root)
  const cwd = await canonicalNativeProject(root)
  const store = new EventStore(path.join(root, "kanna-data")); await store.initialize()
  const project = await store.openProject(cwd)
  const methods: string[] = []
  const codex = new CodexNativeHistory(async (method) => {
    methods.push(method)
    const thread = { id: "native-session", cwd, createdAt: 10, updatedAt: 20, name: "Native fixture", model: "native-model", status: { type: options.active ? "active" : "notLoaded" } }
    if (method === "thread/list") return { data: [thread], nextCursor: null }
    if (options.failRead) throw new Error("PRIVATE provider error")
    if (method === "thread/read") return { thread }
    return { data: [{ id: "turn", items: [{ id: "prompt", type: "userMessage", content: [{ type: "text", text: "Synthetic saved prompt" }] }] }], nextCursor: null }
  }, root)
  const claude = new ClaudeNativeHistory(async () => ({ listSessions: async () => [], getSessionInfo: async () => undefined, getSessionMessages: async () => [] }), root)
  const service = new NativeHistoryService(store, { codex, claude, raw: new NativeHistoryCatalog({}),
    ...(options.resumeEnabled !== undefined ? { resumeEnabled: options.resumeEnabled } : {}),
    ...(options.resumeProviders ? { resumeProviders: options.resumeProviders } : {}) })
  return { root, cwd, store, project, methods, service }
}

test("metadata integrates beside Kanna chats; open is lazy and produces no unread/completion/store events", async () => {
  const { root, store, project, methods, service } = await setup()
  const chat = await store.createChat(project.id)
  await service.refresh(project.id)
  expect(methods).toEqual(["thread/list"])
  const native = service.summaries(project.id)[0]!
  const sidebar = deriveSidebarData(store.state, new Map(), { nativeHistories: new Map([[project.id, [native]]]) })
  expect(sidebar.projectGroups[0]!.chats.map((row) => row.chatId).sort()).toEqual([chat.id, native.id].sort())
  const before = await readFile(path.join(root, "kanna-data", "chats.jsonl"))
  const page = await service.read(project.id, native.id)
  expect(page.entries).toHaveLength(1)
  expect([...store.state.chatsById.values()].every((entry) => !entry.unread)).toBe(true)
  expect(await readFile(path.join(root, "kanna-data", "chats.jsonl"))).toEqual(before)
  expect(store.state.chatsById.size).toBe(1)
  await expect(service.read("missing-project", native.id)).rejects.toThrow("Project not found")
  await expect(service.read(project.id, "/arbitrary/path")).rejects.toThrow("not in this project")
})

test("adoption is atomic/idempotent including concurrent requests and restart; retains native identity without transcript copying", async () => {
  const { root, store, project, service } = await setup({ resumeEnabled: true })
  await service.refresh(project.id)
  const native = service.summaries(project.id)[0]!
  await expect(service.adopt(project.id, native.id, false)).rejects.toThrow("Confirm")
  const [first, second] = await Promise.all([service.adopt(project.id, native.id, true), service.adopt(project.id, native.id, true)])
  expect(first).toEqual(second)
  expect(store.state.chatsById.size).toBe(1)
  expect(service.summaries(project.id)).toEqual([])
  const chat = store.getChat(first.chatId)!
  expect(chat.sessionToken).toBe(native.sessionId)
  expect(chat.provider).toBe("codex")
  expect(chat.nativeHistory?.storeScope).toBe(native.storeScope)
  expect(chat.unread).toBe(false)
  await expect(store.setSessionToken(chat.id, "different-native-session")).rejects.toThrow("original session token")
  expect(store.getChat(chat.id)?.sessionToken).toBe(native.sessionId)
  expect(store.getMessages(chat.id)).toEqual([])
  const reloaded = new EventStore(path.join(root, "kanna-data")); await reloaded.initialize()
  expect(reloaded.getChat(chat.id)?.nativeHistory).toEqual(native)
  expect((await reloaded.adoptNativeHistory(project.id, native)).id).toBe(chat.id)
})

for (const options of [{ active: true, resumeEnabled: true }, { failRead: true, resumeEnabled: true }, { resumeEnabled: false }]) {
  test(`failed or unsafe adoption never creates empty Kanna session: ${JSON.stringify(options)}`, async () => {
    const { store, project, service } = await setup(options)
    await service.refresh(project.id)
    const native = service.summaries(project.id)[0]!
    await expect(service.adopt(project.id, native.id, true)).rejects.toThrow()
    expect(store.state.chatsById.size).toBe(0)
  })
}

test("Qoder discovery reads synthetic configured store and keeps it byte-identical", async () => {
  const { root, cwd, store, project } = await setup()
  const config = path.join(root, "custom-qoder")
  const file = path.join(config, "projects", "encoded", "saved.jsonl")
  await mkdir(path.dirname(file), { recursive: true })
  const data = JSON.stringify({ type: "user", uuid: "u", parentUuid: null, cwd, sessionId: "qoder-native", message: { content: "Synthetic Qoder prompt" } }) + "\n"
  await writeFile(file, data)
  const service = new NativeHistoryService(store, { raw: new NativeHistoryCatalog({ qoder: config }),
    codex: new CodexNativeHistory(async () => { throw new Error("offline") }, root),
    claude: new ClaudeNativeHistory(async () => { throw new Error("offline") }, root) })
  await service.refresh(project.id)
  const [native] = service.summaries(project.id)
  expect(native?.provider).toBe("qoder")
  expect((await service.read(project.id, native!.id)).entries).toHaveLength(1)
  expect(await readFile(file, "utf8")).toBe(data)
  expect(service.status(project.id)).toHaveLength(2)
})

test("native coordinator passes strict Codex resume, skips lost-session recovery and rejects provider switch before mutation", async () => {
  const { root, store, project, service } = await setup({ resumeEnabled: true })
  await service.refresh(project.id)
  const native = service.summaries(project.id)[0]!
  const { chatId } = await service.adopt(project.id, native.id, true)
  const calls: Array<{ strictResume?: boolean; sessionToken?: string | null }> = []
  const coordinator = new AgentCoordinator({ store, onStateChange: () => {},
    codexManager: { getSessionPids: () => new Map(), async startSession(args: typeof calls[number]) {
      calls.push(args); throw new Error("Fixture native resume rejected")
    } } as never,
    checkSessionArtifact: () => { throw new Error("Lost-session recovery must not run") },
  })
  await expect(coordinator.send({ type: "chat.send", chatId, provider: "claude", content: "Fixture", model: "fixture" })).rejects.toThrow("identity changed")
  expect(store.getMessages(chatId)).toEqual([])
  expect(store.getChat(chatId)?.provider).toBe("codex")
  const previous = process.env.CODEX_HOME
  process.env.CODEX_HOME = root
  try {
    await expect(coordinator.send({ type: "chat.send", chatId, provider: "codex", content: "Fixture", model: "fixture" })).rejects.toThrow("Fixture native resume rejected")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.strictResume).toBe(true)
    expect(calls[0]?.sessionToken).toBe(native.sessionId)
    expect(store.getMessages(chatId).some((entry) => entry.kind === "session_restored")).toBe(false)
    expect(store.getChat(chatId)?.sessionToken).toBe(native.sessionId)
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous
  }
})

test("per-provider resume enablement leaves other providers read-only", async () => {
  const { root, cwd, store, project } = await setup({ resumeProviders: ["codex"] })
  const config = path.join(root, "custom-qoder")
  const file = path.join(config, "projects", "encoded", "saved.jsonl")
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ type: "user", uuid: "u", parentUuid: null, cwd, sessionId: "qoder-native", message: { content: "Synthetic Qoder prompt" } }) + "\n")
  const service = new NativeHistoryService(store, { raw: new NativeHistoryCatalog({ qoder: config }),
    codex: new CodexNativeHistory(async () => { throw new Error("offline") }, root),
    claude: new ClaudeNativeHistory(async () => ({ listSessions: async () => [], getSessionInfo: async () => undefined, getSessionMessages: async () => [] }), root),
    resumeProviders: ["codex"] })
  await service.refresh(project.id)
  const [qoder] = service.summaries(project.id)
  expect(qoder?.provider).toBe("qoder")
  expect(qoder?.resume).toBe("read-only")
  expect(qoder?.reason).toContain("disabled")
  await expect(service.adopt(project.id, qoder!.id, true)).rejects.toThrow("disabled")
  expect(store.state.chatsById.size).toBe(0)
})

test("Claude native history lists, reads and adopts with its own store scope", async () => {
  const { root, cwd, store, project } = await setup()
  const claudeRoot = path.join(root, "claude-store")
  await mkdir(claudeRoot)
  const info = { sessionId: "claude-native", cwd, createdAt: 10, lastModified: 20, customTitle: "Claude fixture", fileSize: 100 }
  const messages = [{ type: "user", session_id: "claude-native", message: { role: "user", content: "Synthetic Claude prompt", model: "claude-fixture" } }]
  const claude = new ClaudeNativeHistory(async () => ({
    listSessions: async () => [info],
    getSessionInfo: async () => info,
    getSessionMessages: async () => messages,
  }) as never, claudeRoot)
  const service = new NativeHistoryService(store, { claude, raw: new NativeHistoryCatalog({}),
    codex: new CodexNativeHistory(async () => { throw new Error("offline") }, root), resumeProviders: ["claude"] })
  await service.refresh(project.id)
  const [native] = service.summaries(project.id)
  expect(native?.provider).toBe("claude")
  expect(native?.resume).toBe("confirmation-required")
  expect((await service.read(project.id, native!.id)).entries).toHaveLength(1)
  const { chatId } = await service.adopt(project.id, native!.id, true)
  const chat = store.getChat(chatId)!
  expect(chat.provider).toBe("claude")
  expect(chat.sessionToken).toBe("claude-native")
  expect(chat.nativeHistory?.storeScope).toBe(await canonicalNativeProject(claudeRoot))
  expect(store.getMessages(chatId)).toEqual([])
})

test("Qoder native history adopts with its own store scope", async () => {
  const { root, cwd, store, project } = await setup()
  const config = path.join(root, "custom-qoder")
  const file = path.join(config, "projects", "encoded", "saved.jsonl")
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ type: "user", uuid: "u", parentUuid: null, cwd, sessionId: "qoder-native", message: { content: "Synthetic Qoder prompt" } }) + "\n")
  const service = new NativeHistoryService(store, { raw: new NativeHistoryCatalog({ qoder: config }),
    codex: new CodexNativeHistory(async () => { throw new Error("offline") }, root),
    claude: new ClaudeNativeHistory(async () => ({ listSessions: async () => [], getSessionInfo: async () => undefined, getSessionMessages: async () => [] }), root),
    resumeProviders: ["qoder"] })
  await service.refresh(project.id)
  const [native] = service.summaries(project.id)
  expect(native?.provider).toBe("qoder")
  expect(native?.resume).toBe("confirmation-required")
  const { chatId } = await service.adopt(project.id, native!.id, true)
  const chat = store.getChat(chatId)!
  expect(chat.provider).toBe("qoder")
  expect(chat.sessionToken).toBe("qoder-native")
  expect(chat.nativeHistory?.storeScope).toBe(await canonicalNativeProject(config))
})

test("native coordinator resumes Claude and Qoder by the unchanged session id and never restores", async () => {
  const { root, cwd, store, project } = await setup()
  const claudeRoot = path.join(root, "claude-store"); await mkdir(claudeRoot)
  const qoderRoot = path.join(root, "qoder-store"); await mkdir(qoderRoot)
  const claudeScope = await canonicalNativeProject(claudeRoot)
  const qoderScope = await canonicalNativeProject(qoderRoot)
  const claudeNative = { id: nativeHistoryIdentity("claude", claudeScope, "native-claude"), provider: "claude" as const, sessionId: "native-claude",
    storeScope: claudeScope, cwd, title: "Claude fixture", createdAt: 1, updatedAt: 2, resume: "confirmation-required" as const, reason: "Stop Claude first." }
  const qoderNative = { id: nativeHistoryIdentity("qoder", qoderScope, "native-qoder"), provider: "qoder" as const, sessionId: "native-qoder",
    storeScope: qoderScope, cwd, title: "Qoder fixture", createdAt: 1, updatedAt: 2, resume: "confirmation-required" as const, reason: "Stop Qoder first." }
  const claudeChat = (await store.adoptNativeHistory(project.id, claudeNative)).id
  const qoderChat = (await store.adoptNativeHistory(project.id, qoderNative)).id
  const claudeCalls: Array<{ sessionToken: string | null }> = []
  const qoderCalls: Array<{ sessionToken: string | null }> = []
  const coordinator = new AgentCoordinator({ store, onStateChange: () => {},
    startClaudeSession: async (args) => { claudeCalls.push(args); throw new Error("Fixture Claude resume rejected") },
    qoderManager: { async startTurn(args: { sessionToken: string | null }) { qoderCalls.push(args); throw new Error("Fixture Qoder resume rejected") } } as never,
    checkSessionArtifact: () => { throw new Error("Lost-session recovery must not run") },
    generateTitle: async () => ({ title: "Fixture", usedFallback: true, failureMessage: null }),
  })
  await expect(coordinator.send({ type: "chat.send", chatId: claudeChat, provider: "qoder", content: "Fixture", model: "fixture" })).rejects.toThrow("identity changed")
  await expect(coordinator.send({ type: "chat.send", chatId: qoderChat, provider: "codex", content: "Fixture", model: "fixture" })).rejects.toThrow("identity changed")
  expect(store.getMessages(claudeChat)).toEqual([])
  expect(store.getMessages(qoderChat)).toEqual([])
  const previousClaude = process.env.CLAUDE_CONFIG_DIR
  const previousQoder = process.env.QODER_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = claudeRoot
  process.env.QODER_CONFIG_DIR = qoderRoot
  try {
    await expect(coordinator.send({ type: "chat.send", chatId: claudeChat, provider: "claude", content: "Fixture", model: "fixture" })).rejects.toThrow("Fixture Claude resume rejected")
    await expect(coordinator.send({ type: "chat.send", chatId: qoderChat, provider: "qoder", content: "Fixture", model: "fixture" })).rejects.toThrow("Fixture Qoder resume rejected")
    expect(claudeCalls).toHaveLength(1)
    expect(claudeCalls[0]?.sessionToken).toBe("native-claude")
    expect(qoderCalls).toHaveLength(1)
    expect(qoderCalls[0]?.sessionToken).toBe("native-qoder")
    for (const chatId of [claudeChat, qoderChat]) {
      expect(store.getMessages(chatId).some((entry) => entry.kind === "session_restored")).toBe(false)
    }
    expect(store.getChat(claudeChat)?.sessionToken).toBe("native-claude")
    expect(store.getChat(qoderChat)?.sessionToken).toBe("native-qoder")
    expect(store.getChat(claudeChat)?.provider).toBe("claude")
    expect(store.getChat(qoderChat)?.provider).toBe("qoder")
  } finally {
    if (previousClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previousClaude
    if (previousQoder === undefined) delete process.env.QODER_CONFIG_DIR
    else process.env.QODER_CONFIG_DIR = previousQoder
  }
})

test("queued native message is retained when the native store moved while it waited", async () => {
  const { root, cwd, store, project } = await setup()
  const claudeRoot = path.join(root, "claude-store"); await mkdir(claudeRoot)
  const otherRoot = path.join(root, "other-claude"); await mkdir(otherRoot)
  const scope = await canonicalNativeProject(claudeRoot)
  const native = { id: nativeHistoryIdentity("claude", scope, "native-claude"), provider: "claude" as const, sessionId: "native-claude",
    storeScope: scope, cwd, title: "Claude fixture", createdAt: 1, updatedAt: 2, resume: "confirmation-required" as const, reason: "Stop Claude first." }
  const chatId = (await store.adoptNativeHistory(project.id, native)).id
  const queued = await store.enqueueMessage(chatId, { content: "Queued prompt", attachments: [], provider: "claude" })
  const coordinator = new AgentCoordinator({ store, onStateChange: () => {},
    startClaudeSession: async () => { throw new Error("Fixture must not start") }, checkSessionArtifact: () => { throw new Error("Fixture must not recover") } })
  const previous = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = otherRoot
  try {
    await expect(coordinator.steer({ type: "message.steer", chatId, queuedMessageId: queued.id })).rejects.toThrow("scope changed")
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
  }
  expect(store.getQueuedMessage(chatId, queued.id)?.content).toBe("Queued prompt")
  expect(store.getMessages(chatId)).toEqual([])
  expect(store.getChat(chatId)?.sessionToken).toBe("native-claude")
})

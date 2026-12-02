import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { CodexAppServerManager } from "./codex-app-server"

class NativeFixtureProcess extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  methods: string[] = []
  killed = false
  constructor(reply: (method: string) => { result?: unknown; error?: { message: string } }) {
    super()
    this.stdin.on("data", (chunk) => {
      const message = JSON.parse(chunk.toString())
      this.methods.push(message.method)
      if (!message.id) return
      this.stdout.write(JSON.stringify({ id: message.id, ...reply(message.method) }) + "\n")
    })
  }
  kill() { this.killed = true; this.stdout.end(); this.stderr.end(); this.emit("close", 0) }
}

for (const result of ["missing", "busy", "wrong-id", "same-id"]) {
  test(`Codex imported resume fails closed: ${result}`, async () => {
    const child = new NativeFixtureProcess((method) => {
      if (method === "initialize") return { result: {} }
      if (result === "missing") return { error: { message: "thread/resume failed: thread not found" } }
      if (result === "busy") return { error: { message: "already active writer" } }
      return { result: { thread: { id: result === "same-id" ? "native" : "different" } } }
    })
    const manager = new CodexAppServerManager({ spawnProcess: () => child as never })
    try {
      const start = manager.startSession({ chatId: "mapped", cwd: "/tmp", model: "fixture-model", sessionToken: "native", strictResume: true })
      if (result === "same-id") expect(await start).toEqual({ sessionToken: "native", resumeFellBack: false })
      else await expect(start).rejects.toThrow()
      expect(child.methods).toEqual(["initialize", "initialized", "thread/resume"])
      expect(child.methods).not.toContain("thread/start")
      if (result !== "same-id") expect(child.killed).toBe(true)
    } finally { manager.stopAll() }
  })
}

test("Codex native reader initializes read-only probe and closes it; never takes thread ownership", async () => {
  const child = new NativeFixtureProcess(() => ({ result: { data: [], nextCursor: null } }))
  const manager = new CodexAppServerManager({ spawnProcess: () => child as never })
  expect(await manager.readNativeHistory("/tmp", "thread/list", { useStateDbOnly: true })).toEqual({ data: [], nextCursor: null })
  expect(child.methods).toEqual(["initialize", "initialized", "thread/list"])
  expect(child.killed).toBe(true)
})

test("Codex strict native resume refuses absent identity before spawning", async () => {
  let spawned = false
  const manager = new CodexAppServerManager({ spawnProcess: () => { spawned = true; throw new Error("unexpected") } })
  await expect(manager.startSession({ chatId: "mapped", cwd: "/tmp", model: "fixture", sessionToken: null, strictResume: true })).rejects.toThrow("original thread identity")
  expect(spawned).toBe(false)
})

test("native send identity guard accepts Codex, Claude and Qoder and rejects provider, session, fork, project and store changes", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { default: path } = await import("node:path")
  const { assertNativeResumeIdentity, canonicalNativeProject, nativeHistoryIdentity } = await import("./native-history")
  const root = await mkdtemp(path.join(tmpdir(), "kanna-native-identity-"))
  try {
    const cwd = await canonicalNativeProject(root)
    for (const provider of ["codex", "claude", "qoder"] as const) {
      const store = path.join(root, `${provider}-store`)
      const { mkdir } = await import("node:fs/promises")
      await mkdir(store)
      const scope = await canonicalNativeProject(store)
      const native = { id: nativeHistoryIdentity(provider, scope, "original"), provider, sessionId: "original", storeScope: scope,
        cwd, title: "Fixture", createdAt: 1, updatedAt: 2, resume: "confirmation-required" as const, reason: "Stop native writer first." }
      const args = { provider, sessionToken: "original", cwd }
      await assertNativeResumeIdentity(native, args, store)
      for (const change of [{ provider: provider === "codex" ? "claude" : "codex" }, { sessionToken: "changed" }, { pendingForkSessionToken: "fork" }]) {
        await expect(assertNativeResumeIdentity(native, { ...args, ...change }, store)).rejects.toThrow("identity changed")
      }
      await expect(assertNativeResumeIdentity({ ...native, cwd: "/different" }, args, store)).rejects.toThrow("scope changed")
      await expect(assertNativeResumeIdentity({ ...native, storeScope: "/different" }, args, store)).rejects.toThrow("scope changed")
      await expect(assertNativeResumeIdentity({ ...native, id: nativeHistoryIdentity(provider, scope, "other") }, args, store)).rejects.toThrow("scope changed")
      await expect(assertNativeResumeIdentity(native, args, path.join(root, "missing-store"))).rejects.toThrow("unavailable")
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})

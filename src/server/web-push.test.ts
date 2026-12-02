import { afterEach, expect, test } from "bun:test"
import { createECDH, randomBytes } from "node:crypto"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ChatRecord } from "./events"
import { WebPushManager } from "./web-push"
import { handleWebPushRequest } from "./web-push-routes"

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const contact = "mailto:ops@example.test"

function subscription(suffix = "1") {
  const ecdh = createECDH("prime256v1")
  return { endpoint: `https://web.push.apple.com/synthetic-${suffix}`, keys: { p256dh: ecdh.generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") } }
}

async function fixture(status = 201) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "kanna-push-test-"))
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }))
  const chats = new Map<string, ChatRecord>()
  const deliveries: { endpoint: string; payload: Record<string, unknown> }[] = []
  const manager = new WebPushManager({ dataDir, contact, getChat: (id) => chats.get(id), send: async (target, payload) => {
    deliveries.push({ endpoint: target.endpoint, payload: JSON.parse(payload) })
    return new Response(null, { status })
  } })
  await manager.initialize()
  cleanups.push(() => manager.stop())
  const chat = { id: "synthetic-chat", unread: true, lastTurnOutcome: "success", lastTurnStartedAt: 10, lastTurnEndedAt: 20, turnCount: 1 } as ChatRecord
  chats.set(chat.id, chat)
  return { manager, dataDir, chats, chat, deliveries }
}

test("shared completion pipeline dedups, excludes history/cancelled/hidden and keeps failed semantics explicit", async () => {
  const f = await fixture()
  await f.manager.subscribe(subscription())
  expect((await f.manager.snapshot()).count).toBe(0)
  await f.manager.recordCompletion({ ...f.chat })
  await f.manager.recordCompletion({ ...f.chat })
  await f.manager.flush()
  expect(f.deliveries).toHaveLength(1)
  expect((await f.manager.snapshot()).count).toBe(1)
  expect(JSON.stringify(f.deliveries)).not.toContain("title")
  await f.manager.recordCompletion({ ...f.chat, lastTurnOutcome: "cancelled", lastTurnEndedAt: 30 })
  await f.manager.recordCompletion({ ...f.chat, id: "subchat", parentChatId: f.chat.id })
  await f.manager.recordCompletion({ ...f.chat, id: "hidden", hidden: true })
  await f.manager.flush()
  expect(f.deliveries).toHaveLength(1)
  Object.assign(f.chat, { lastTurnOutcome: "failed", lastTurnEndedAt: 40, turnCount: 2 })
  await f.manager.recordCompletion({ ...f.chat })
  await f.manager.flush()
  expect(f.deliveries).toHaveLength(2)
  expect(f.deliveries[1]!.payload.outcome).toBe("failed")
  expect((await f.manager.snapshot()).count).toBe(1) // unread chats, not token/turn count
})

test("read compare-and-clear does not drop a later completion; persistence prevents resend after restart", async () => {
  const f = await fixture()
  await f.manager.subscribe(subscription())
  await f.manager.recordCompletion({ ...f.chat })
  const old = (await f.manager.snapshot()).pending[0]!
  Object.assign(f.chat, { lastTurnEndedAt: 50, turnCount: 2 })
  await f.manager.recordCompletion({ ...f.chat })
  expect((await f.manager.read(f.chat.id, old.completionId)).count).toBe(1)
  const current = (await f.manager.snapshot()).pending[0]!
  expect((await f.manager.read(f.chat.id, current.completionId)).count).toBe(0)
  await f.manager.flush()
  const restarted = new WebPushManager({ dataDir: f.dataDir, contact, getChat: (id) => f.chats.get(id), send: async () => { throw new Error("should not resend") } })
  await restarted.initialize()
  expect(restarted.publicKey).toBe(f.manager.publicKey)
  await restarted.recordCompletion({ ...f.chat })
  expect((await restarted.snapshot()).count).toBe(0)
  await restarted.stop()
  for (const name of ["web-push.json", "web-push-vapid.json"]) expect((await stat(path.join(f.dataDir, name))).mode & 0o777).toBe(0o600)
})

test("existing read/archive/delete flags prune unread; expired subscriptions removed", async () => {
  for (const status of [404, 410]) {
    const f = await fixture(status)
    await f.manager.subscribe(subscription())
    await f.manager.recordCompletion({ ...f.chat })
    await f.manager.flush()
    const persisted = JSON.parse(await readFile(path.join(f.dataDir, "web-push.json"), "utf8"))
    expect(persisted.subscriptions).toHaveLength(0)
    f.chat.unread = false
    expect((await f.manager.snapshot()).count).toBe(0)
  }
  const f = await fixture()
  await f.manager.subscribe(subscription())
  await f.manager.recordCompletion({ ...f.chat })
  f.chat.archivedAt = 30
  expect((await f.manager.snapshot()).count).toBe(0)
})

test("storage corruption fails closed without replacing keys/state; unconfigured does not create keys", async () => {
  const f = await fixture()
  const keyFile = path.join(f.dataDir, "web-push-vapid.json")
  const keys = await readFile(keyFile, "utf8")
  await writeFile(path.join(f.dataDir, "web-push.json"), "not-json")
  const broken = new WebPushManager({ dataDir: f.dataDir, contact, getChat: () => undefined })
  await expect(broken.initialize()).rejects.toThrow("existing state was not replaced")
  expect(await readFile(keyFile, "utf8")).toBe(keys)
  expect(await readFile(path.join(f.dataDir, "web-push.json"), "utf8")).toBe("not-json")
  const disabled = new WebPushManager({ dataDir: path.join(f.dataDir, "disabled"), getChat: () => undefined })
  await disabled.initialize()
  expect(disabled.publicKey).toBeNull()
  expect(disabled.configured).toBe(false)
  await expect(stat(path.join(f.dataDir, "disabled"))).rejects.toThrow()
})

test("HTTP API requires authenticated owner and exact origin; rejects oversized or invalid input", async () => {
  const f = await fixture()
  const context = { authenticated: true, origin: "https://kanna.example.test" }
  const request = (route: string, body: unknown, headers: Record<string, string> = {}) => new Request(`${context.origin}/api/web-push/${route}`, { method: "POST", headers: { origin: context.origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
  const status = new Request(`${context.origin}/api/web-push/status`)
  expect((await handleWebPushRequest(status, f.manager, { ...context, authenticated: false }))?.status).toBe(401)
  expect((await handleWebPushRequest(request("subscribe", { subscription: subscription() }, { origin: "https://evil.test" }), f.manager, context))?.status).toBe(403)
  expect((await handleWebPushRequest(request("subscribe", { subscription: { endpoint: "http://127.0.0.1/" } }), f.manager, context))?.status).toBe(400)
  expect((await handleWebPushRequest(request("subscribe", { padding: "x".repeat(8193) }), f.manager, context))?.status).toBe(413)
  expect((await handleWebPushRequest(request("subscribe", { subscription: subscription() }), f.manager, context))?.status).toBe(200)
  const result = await handleWebPushRequest(status, f.manager, context)
  expect(result?.headers.get("cache-control")).toBe("no-store")
  expect(await result?.text()).not.toContain("endpoint")
  expect((await handleWebPushRequest(request("read", { chatId: "other-owner", completionId: "a".repeat(43) }), f.manager, { ...context, authenticated: false }))?.status).toBe(401)
})

test("transient delivery failure retains unread and stop cancels retries", async () => {
  const f = await fixture(503)
  await f.manager.subscribe(subscription())
  await f.manager.recordCompletion({ ...f.chat })
  await f.manager.flush()
  expect(f.deliveries).toHaveLength(1)
  expect((await f.manager.snapshot()).count).toBe(1)
  await f.manager.stop()
  expect((await f.manager.snapshot()).count).toBe(1)
})

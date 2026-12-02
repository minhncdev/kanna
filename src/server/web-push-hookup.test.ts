import { afterEach, expect, spyOn, test } from "bun:test"
import { createECDH, randomBytes } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { startTestServer } from "./__fixtures__/test-server"
import { TurnFileTracker } from "./worktree-snapshot"
import * as transport from "./web-push-transport"
import { PROXY_AUTH_HEADER } from "../shared/cloud-api"
import { createConnectTokenManager } from "./cloud/connect-token"
import type { CloudRuntime } from "./cloud"

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function start(options: { password?: string; cloud?: CloudRuntime; corrupt?: boolean; contact?: string | null } = {}) {
  const { contact = "mailto:synthetic@example.test", corrupt, ...serverOptions } = options
  const dataDir = await mkdtemp(path.join(tmpdir(), "kanna-push-hookup-"))
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }))
  if (corrupt) await writeFile(path.join(dataDir, "web-push-vapid.json"), "broken")
  const clientDistDir = path.join(dataDir, "client")
  await mkdir(clientDistDir)
  await writeFile(path.join(clientDistDir, "push-sw.js"), "/* synthetic worker */")
  const socket = createServer()
  await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve))
  const port = (socket.address() as { port: number }).port
  await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()))
  const previous = process.env.KANNA_WEB_PUSH_CONTACT
  if (contact === null) delete process.env.KANNA_WEB_PUSH_CONTACT
  else process.env.KANNA_WEB_PUSH_CONTACT = contact
  let server: Awaited<ReturnType<typeof startTestServer>>
  try {
    server = await startTestServer({ dataDir, clientDistDir, port, strictPort: true, openBrowser: false, ...serverOptions })
  } finally {
    if (previous === undefined) delete process.env.KANNA_WEB_PUSH_CONTACT
    else process.env.KANNA_WEB_PUSH_CONTACT = previous
  }
  expect(process.env.KANNA_WEB_PUSH_CONTACT).toBe(previous)
  cleanups.push(server.stop)
  return { ...server, dataDir, base: `http://127.0.0.1:${server.port}` }
}

function subscription() {
  const ecdh = createECDH("prime256v1")
  return { endpoint: "https://web.push.apple.com/synthetic-hookup-only", keys: { p256dh: ecdh.generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") } }
}

async function eventually(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await check()) return
    await Bun.sleep(20)
  }
  throw new Error("Synthetic push hook did not settle")
}

test("server terminal hook preserves file tracker, persists completions and serves guarded push routes", async () => {
  const sends = spyOn(transport, "sendWebPush").mockResolvedValue(new Response(null, { status: 201 }))
  const endTurn = spyOn(TurnFileTracker.prototype, "endTurn").mockResolvedValue(undefined)
  cleanups.push(async () => { sends.mockRestore(); endTurn.mockRestore() })
  const server = await start({ password: "synthetic-password" })
  const login = await fetch(`${server.base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: server.base }, body: JSON.stringify({ password: "synthetic-password" }) })
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!
  const headers = { Cookie: cookie, Origin: server.base, "Content-Type": "application/json" }
  expect((await fetch(`${server.base}/api/web-push/status`)).status).toBe(401)
  expect((await fetch(`${server.base}/api/web-push/subscribe`, { method: "POST", headers: { ...headers, Origin: "https://evil.test" }, body: "{}" })).status).toBe(403)
  expect((await fetch(`${server.base}/api/web-push/subscribe`, { method: "POST", headers, body: JSON.stringify({ subscription: subscription() }) })).status).toBe(200)
  const status = async () => (await fetch(`${server.base}/api/web-push/status`, { headers })).json() as Promise<{ count: number; pending: { chatId: string; completionId: string }[] }>
  const project = await server.store.openProject(server.dataDir, "Synthetic PWA")
  const chat = await server.store.createChat(project.id)
  expect((await status()).count).toBe(0)
  await server.store.recordTurnStarted(chat.id)
  await server.store.recordTurnFinished(chat.id)
  await eventually(async () => (await status()).count === 1 && sends.mock.calls.length === 1)
  expect(endTurn).toHaveBeenCalledWith(chat.id)
  expect(sends.mock.calls[0]![1]).not.toContain("Synthetic PWA")
  const pending = (await status()).pending[0]!
  expect(pending.chatId).toBe(chat.id)
  const read = await fetch(`${server.base}/api/web-push/read`, { method: "POST", headers, body: JSON.stringify(pending) })
  expect((await read.json() as { count: number }).count).toBe(0)
  await server.store.recordTurnStarted(chat.id)
  await server.store.recordTurnCancelled(chat.id)
  expect((await status()).count).toBe(0)
  await server.store.recordTurnStarted(chat.id)
  await server.store.recordTurnFailed(chat.id, "synthetic private failure")
  await eventually(async () => sends.mock.calls.length === 2)
  expect(JSON.parse(sends.mock.calls[1]![1]).outcome).toBe("failed")
  const worker = await fetch(`${server.base}/push-sw.js`)
  expect(worker.headers.get("cache-control")).toBe("no-store")
  expect(worker.headers.get("content-type")).toContain("javascript")
})

test("anonymous local denied; absent configuration and corrupt keys leave main server available", async () => {
  const anonymous = await start()
  expect((await fetch(`${anonymous.base}/api/web-push/status`)).status).toBe(401)
  const disabled = await start({ password: "synthetic-password", contact: null })
  const auth = async (base: string) => {
    const response = await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ password: "synthetic-password" }) })
    return response.headers.get("set-cookie")!.split(";")[0]!
  }
  expect((await fetch(`${disabled.base}/api/web-push/status`, { headers: { Cookie: await auth(disabled.base) } })).status).toBe(503)
  const corrupt = await start({ password: "synthetic-password", corrupt: true })
  expect((await fetch(`${corrupt.base}/api/web-push/status`, { headers: { Cookie: await auth(corrupt.base) } })).status).toBe(503)
  expect(await readFile(path.join(corrupt.dataDir, "web-push-vapid.json"), "utf8")).toBe("broken")
  expect((await fetch(`${corrupt.base}/auth/status`)).status).toBe(200)
})

test("paired proxy may configure push; raw tunnel cannot bypass owner auth", async () => {
  const cloud = {
    identity: {
      proxySecret: "synthetic-proxy", appOrigin: "https://synthetic.kanna.sh", tunnelHost: "tunnel.kanna.sh",
      controlUrl: "https://control.example.test", machineToken: "synthetic-machine", subdomain: "synthetic",
      tunnelToken: "synthetic-tunnel", enabled: true,
    },
    connectTokens: createConnectTokenManager(), start() {}, async stop() {},
  } as CloudRuntime
  const server = await start({ cloud })
  const url = `${server.base}/api/web-push/status`
  expect((await fetch(url, { headers: { Host: "tunnel.kanna.sh" } })).status).toBe(404)
  expect((await fetch(url, { headers: { Host: "tunnel.kanna.sh", [PROXY_AUTH_HEADER]: "synthetic-proxy" } })).status).toBe(200)
})

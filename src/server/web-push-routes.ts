import type { WebPushManager } from "./web-push"

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } })

/** Call only behind the machine's Host/Origin guard. No anonymous local subscriptions. */
export async function handleWebPushRequest(req: Request, manager: WebPushManager, context: { authenticated: boolean; origin: string }) {
  const url = new URL(req.url)
  if (!url.pathname.startsWith("/api/web-push/")) return null
  if (!context.authenticated) return json({ error: "Authentication required for Web Push" }, 401)
  if (!manager.configured || !manager.publicKey) return json({ error: "Set KANNA_WEB_PUSH_CONTACT to an operator mailto: or HTTPS contact URL" }, 503)
  if (url.pathname === "/api/web-push/status" && req.method === "GET") return json({ publicKey: manager.publicKey, ...await manager.snapshot() })
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)
  if (req.headers.get("origin") !== context.origin) return json({ error: "Forbidden origin" }, 403)
  if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return json({ error: "JSON required" }, 415)
  if (Number(req.headers.get("content-length") ?? 0) > 8192) return json({ error: "Payload too large" }, 413)
  try {
    const reader = req.body?.getReader()
    if (!reader) return json({ error: "JSON required" }, 400)
    let size = 0
    const chunks: Uint8Array[] = []
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 8192) { await reader.cancel(); return json({ error: "Payload too large" }, 413) }
      chunks.push(value)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid payload" }, 400)
    if (url.pathname === "/api/web-push/subscribe") return json(await manager.subscribe(body.subscription))
    if (url.pathname === "/api/web-push/unsubscribe" && typeof body.endpoint === "string" && body.endpoint.length <= 2048) {
      await manager.unsubscribe(body.endpoint)
      return json({ ok: true })
    }
    if (url.pathname === "/api/web-push/read" && typeof body.chatId === "string" && body.chatId.length > 0 && body.chatId.length < 256
      && typeof body.completionId === "string" && /^[A-Za-z0-9_-]{43}$/.test(body.completionId)) return json(await manager.read(body.chatId, body.completionId))
    return json({ error: "Invalid Web Push request" }, 400)
  } catch (error) {
    // Validation details, endpoint tokens and storage paths never reach browser/logs.
    return json({ error: "Cannot save Web Push request" }, typeof (error as NodeJS.ErrnoException)?.code === "string" ? 500 : 400)
  }
}

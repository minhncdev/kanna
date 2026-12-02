import { createHash, randomUUID } from "node:crypto"
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { tracksUnread, type ChatRecord } from "./events"
import { generateVapidKeys, sendWebPush, validVapidContact, validatePushSubscription, validateVapidKeys, type VapidKeys, type WebPushSubscription } from "./web-push-transport"

export interface PendingCompletion {
  chatId: string
  completionId: string
  endedAt: number
  outcome: "success" | "failed"
}

interface PushState {
  version: 1
  revision: number
  subscriptions: WebPushSubscription[]
  pending: PendingCompletion[]
  lastCompletion: Record<string, string>
}

export interface PushSnapshot {
  revision: number
  count: number
  pending: PendingCompletion[]
}

const digest = (value: string) => createHash("sha256").update(value).digest("base64url")
export const completionId = (chat: Pick<ChatRecord, "id" | "turnCount" | "lastTurnStartedAt" | "lastTurnEndedAt">) =>
  digest(`${chat.id}:${chat.turnCount ?? 0}:${chat.lastTurnStartedAt ?? 0}:${chat.lastTurnEndedAt ?? 0}`)

async function atomicWrite(file: string, value: unknown) {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" })
    await rename(temp, file)
  } finally {
    await unlink(temp).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error })
  }
}

export class WebPushManager {
  private state: PushState = { version: 1, revision: 0, subscriptions: [], pending: [], lastCompletion: {} }
  private keys: VapidKeys | null = null
  private chain = Promise.resolve()
  private stopped = false
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private sends = new Set<Promise<void>>()
  private statePath: string
  readonly configured: boolean

  constructor(private options: {
    dataDir: string
    contact?: string
    getChat: (id: string) => ChatRecord | undefined
    send?: typeof sendWebPush
    warn?: (message: string) => void
  }) {
    this.statePath = path.join(options.dataDir, "web-push.json")
    this.configured = validVapidContact(options.contact)
  }

  async initialize() {
    if (!this.configured) return
    await mkdir(this.options.dataDir, { recursive: true })
    const keyPath = path.join(this.options.dataDir, "web-push-vapid.json")
    try {
      this.keys = validateVapidKeys(JSON.parse(await readFile(keyPath, "utf8")))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Cannot read Web Push VAPID keys; existing keys were not replaced")
      const keys = generateVapidKeys()
      try { await writeFile(keyPath, JSON.stringify(keys), { mode: 0o600, flag: "wx" }); this.keys = keys }
      catch (writeError) {
        if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError
        this.keys = validateVapidKeys(JSON.parse(await readFile(keyPath, "utf8")))
      }
    }
    await chmod(keyPath, 0o600)
    try {
      const state = JSON.parse(await readFile(this.statePath, "utf8")) as PushState
      if (state.version !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0
        || !Array.isArray(state.pending) || !Array.isArray(state.subscriptions) || state.subscriptions.length > 64
        || !state.lastCompletion || typeof state.lastCompletion !== "object" || Array.isArray(state.lastCompletion)) throw new Error("Invalid state")
      state.subscriptions = state.subscriptions.map(validatePushSubscription)
      for (const item of state.pending) {
        if (!item || typeof item.chatId !== "string" || typeof item.completionId !== "string"
          || !Number.isFinite(item.endedAt) || !["success", "failed"].includes(item.outcome)) throw new Error("Invalid completion")
      }
      for (const value of Object.values(state.lastCompletion)) if (typeof value !== "string") throw new Error("Invalid completion index")
      this.state = state
      await chmod(this.statePath, 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Cannot read Web Push state; existing state was not replaced")
    }
  }

  get publicKey() { return this.keys?.publicKey ?? null }

  private transaction<T>(change: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      const before = structuredClone(this.state)
      try { return await change() }
      catch (error) { this.state = before; throw error }
    })
    this.chain = next.then(() => {}, () => {})
    return next
  }

  private async persist() {
    this.state.revision++
    await atomicWrite(this.statePath, this.state)
  }

  private reconcile() {
    this.state.pending = this.state.pending.filter((item) => {
      const chat = this.options.getChat(item.chatId)
      return chat && !chat.deletedAt && !chat.archivedAt && chat.unread && tracksUnread(chat)
    })
    for (const id of Object.keys(this.state.lastCompletion)) {
      if (!this.options.getChat(id) || this.options.getChat(id)?.deletedAt) delete this.state.lastCompletion[id]
    }
  }

  private current(): PushSnapshot {
    return { revision: this.state.revision, count: this.state.pending.length, pending: this.state.pending.map((item) => ({ ...item })) }
  }

  snapshot() {
    return this.transaction(async () => {
      const before = this.state.pending.length
      this.reconcile()
      if (before !== this.state.pending.length) await this.persist()
      return this.current()
    })
  }

  subscribe(value: unknown) {
    const subscription = validatePushSubscription(value)
    return this.transaction(async () => {
      if (!this.keys || this.stopped) throw new Error("Web Push unavailable")
      const index = this.state.subscriptions.findIndex((item) => item.endpoint === subscription.endpoint)
      if (index < 0 && this.state.subscriptions.length >= 64) throw new Error("Too many push subscriptions")
      if (index < 0) this.state.subscriptions.push(subscription)
      else this.state.subscriptions[index] = subscription
      await this.persist()
      return this.current()
    })
  }

  unsubscribe(endpoint: string) {
    return this.transaction(async () => {
      this.state.subscriptions = this.state.subscriptions.filter((item) => item.endpoint !== endpoint)
      await this.persist()
    })
  }

  read(chatId: string, id: string) {
    return this.transaction(async () => {
      // A stale view must not clear a newer turn completing during its request.
      const before = this.state.pending.length
      this.state.pending = this.state.pending.filter((item) => item.chatId !== chatId || item.completionId !== id)
      this.reconcile()
      if (before !== this.state.pending.length) await this.persist()
      return this.current()
    })
  }

  async recordCompletion(chat: ChatRecord | undefined) {
    if (!this.keys || this.stopped || !chat || !chat.unread || !tracksUnread(chat) || chat.deletedAt || chat.archivedAt
      || !chat.lastTurnEndedAt || !["success", "failed"].includes(chat.lastTurnOutcome ?? "")) return
    const item: PendingCompletion = { chatId: chat.id, completionId: completionId(chat), endedAt: chat.lastTurnEndedAt, outcome: chat.lastTurnOutcome as "success" | "failed" }
    const subscriptions = await this.transaction(async () => {
      if (this.state.lastCompletion[item.chatId] === item.completionId || !this.state.subscriptions.length) return []
      this.reconcile()
      this.state.lastCompletion[item.chatId] = item.completionId
      this.state.pending = this.state.pending.filter((pending) => pending.chatId !== item.chatId)
      this.state.pending.push(item)
      await this.persist()
      return [...this.state.subscriptions]
    })
    for (const subscription of subscriptions) this.deliver(subscription, item, 0)
  }

  private deliver(subscription: WebPushSubscription, item: PendingCompletion, attempt: number) {
    if (this.stopped) return
    const work = (async () => {
      const snapshot = await this.snapshot()
      if (!snapshot.pending.some((pending) => pending.completionId === item.completionId)
        || !this.state.subscriptions.some((entry) => entry.endpoint === subscription.endpoint)) return
      const payload = JSON.stringify({ version: 1, ...snapshot, pending: undefined, ...item })
      let retry = false
      try {
        const response = await (this.options.send ?? sendWebPush)(subscription, payload, this.keys!, this.options.contact!, digest(item.chatId).slice(0, 32))
        if (response.status === 404 || response.status === 410) await this.unsubscribe(subscription.endpoint)
        else if (response.status === 429 || response.status >= 500) retry = true
        else if (!response.ok) this.options.warn?.(`Web Push rejected (${response.status}); check VAPID configuration`)
      } catch { retry = true }
      if (retry && attempt < 2 && !this.stopped) {
        const timer = setTimeout(() => { this.timers.delete(timer); this.deliver(subscription, item, attempt + 1) }, attempt ? 5000 : 1000)
        timer.unref?.()
        this.timers.add(timer)
      } else if (retry) this.options.warn?.("Web Push delivery unavailable; completion remains unread")
    })().catch(() => { this.options.warn?.("Web Push delivery failed; no subscription or key details logged") })
    this.sends.add(work)
    void work.finally(() => this.sends.delete(work))
  }

  async flush() { await this.chain; await Promise.all([...this.sends]) }

  async stop() {
    this.stopped = true
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    await this.flush()
  }
}

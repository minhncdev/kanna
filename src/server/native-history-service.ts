import { homedir } from "node:os"
import path from "node:path"
import { ClaudeNativeHistory, CodexNativeHistory, NativeHistoryCatalog, canonicalNativeProject } from "./native-history"
import { CodexAppServerManager } from "./codex-app-server"
import type { NativeConversationPage, NativeHistoryProvider, NativeHistorySummary } from "../shared/native-history"
import type { EventStore } from "./event-store"

/** Project-scoped, refreshable metadata. Never scans client-supplied file names. */
export class NativeHistoryService {
  private readonly projects = new Map<string, NativeHistorySummary[]>()
  private readonly refreshing = new Map<string, Promise<void>>()
  private readonly warnings = new Map<string, string[]>()
  private readonly codex: CodexNativeHistory
  private readonly raw: NativeHistoryCatalog
  private readonly resumeProviders: Set<NativeHistoryProvider>
  private readonly claude: ClaudeNativeHistory

  constructor(private readonly store: EventStore, options: {
    codex?: CodexNativeHistory; raw?: NativeHistoryCatalog; claude?: ClaudeNativeHistory
    /** Legacy switch: true enables every provider whose resume path fails closed. */
    resumeEnabled?: boolean
    resumeProviders?: readonly NativeHistoryProvider[]
  } = {}) {
    this.resumeProviders = new Set(options.resumeProviders ?? (options.resumeEnabled === true ? ["codex", "claude", "qoder"] : []))
    const manager = new CodexAppServerManager()
    this.codex = options.codex ?? new CodexNativeHistory((method, params, cwd) => manager.readNativeHistory(cwd!, method, params))
    this.raw = options.raw ?? new NativeHistoryCatalog({ qoder: process.env.QODER_CONFIG_DIR || path.join(homedir(), ".qoder") })
    this.claude = options.claude ?? new ClaudeNativeHistory()
  }

  private project(projectId: string) {
    const project = this.store.state.projectsById.get(projectId)
    if (!project || project.deletedAt) throw new Error("Project not found")
    return project
  }

  summaries(projectId: string) {
    return (this.projects.get(projectId) ?? []).filter((native) => ![...this.store.state.chatsById.values()].some((chat) =>
      chat.provider === native.provider && chat.sessionToken === native.sessionId && (!chat.nativeHistory || chat.nativeHistory.storeScope === native.storeScope)))
      .map((native): NativeHistorySummary => this.canResume(native.provider) ? native : { ...native, resume: "read-only", reason: this.disabledReason(native.provider) })
  }
  status(projectId: string) { return this.warnings.get(projectId) ?? [] }

  private canResume(provider: NativeHistoryProvider) { return this.resumeProviders.has(provider) }

  private disabledReason(provider: NativeHistoryProvider) {
    const label = provider === "codex" ? "Codex" : provider === "claude" ? "Claude" : "Qoder"
    return `${label} native resume is disabled in this Kanna build. History remains read-only; no session was created.`
  }

  refresh(projectId: string): Promise<void> {
    const pending = this.refreshing.get(projectId)
    if (pending) return pending
    const work = this.scan(projectId).finally(() => this.refreshing.delete(projectId))
    this.refreshing.set(projectId, work)
    return work
  }

  private async scan(projectId: string) {
    const cwd = await canonicalNativeProject(this.project(projectId).localPath)
    const found = new Map<string, NativeHistorySummary>()
    const warnings: string[] = []
    const add = (sessions: NativeHistorySummary[]) => { for (const native of sessions) found.set(native.id, native) }
    await Promise.all([
      (async () => {
        try {
          let cursor: string | undefined
          const seen = new Set<string>()
          for (let count = 0; count < 200; count++) {
            const page = await this.codex.list(cwd, { cursor })
            add(page.sessions)
            if (!page.nextCursor || seen.has(page.nextCursor)) break
            seen.add(page.nextCursor)
            cursor = page.nextCursor
            if (count === 199) warnings.push("Codex metadata limit reached. Narrow history in its native client.")
          }
        } catch { warnings.push("Codex indexed history unavailable. Existing Kanna chats remain available.") }
      })(),
      (async () => {
        try {
          for (let offset = 0; offset < 20_000; offset += 100) {
            const page = await this.claude.list(cwd, { offset })
            add(page.sessions)
            if (page.nextOffset === null) break
            if (offset === 19_900) warnings.push("Claude metadata limit reached. Narrow history in its native client.")
          }
        } catch { warnings.push("Claude native history unavailable. Existing Kanna chats remain available.") }
      })(),
      (async () => { try { add(await this.raw.scan(cwd)) } catch { warnings.push("Qoder native history unavailable.") } })(),
    ])
    this.projects.set(projectId, [...found.values()].sort((a, b) => b.updatedAt - a.updatedAt))
    this.warnings.set(projectId, warnings)
  }

  private summary(projectId: string, id: string) {
    this.project(projectId)
    const native = this.projects.get(projectId)?.find((entry) => entry.id === id)
    if (!native) throw new Error("Native conversation is not in this project. Refresh native histories first.")
    return native
  }

  async read(projectId: string, id: string, cursor?: string): Promise<NativeConversationPage> {
    const native = this.summary(projectId, id)
    if (native.provider === "qoder") {
      if (cursor !== undefined && !/^\d{1,16}$/.test(cursor)) throw new Error("Invalid native history cursor.")
      const page = await this.raw.read(native.cwd, native.id, cursor === undefined ? undefined : Number(cursor))
      return { ...page, cursor: page.before === null ? null : String(page.before), direction: "older", model: native.model, modelProvider: native.modelProvider }
    }
    const page = await (native.provider === "codex" ? this.codex : this.claude).read(native.cwd, native.id, cursor)
    return { ...page, cursor: page.nextCursor, direction: native.provider === "claude" ? "newer" : "older" }
  }

  async adopt(projectId: string, id: string, confirmStopped: boolean) {
    if (confirmStopped !== true) throw new Error("Confirm the native session is stopped before resuming.")
    const native = this.summary(projectId, id)
    if (native.resume === "read-only") throw new Error(native.reason)
    if (!this.canResume(native.provider)) throw new Error(this.disabledReason(native.provider))
    const page = await this.read(projectId, id)
    if (page.readOnlyReason) throw new Error(page.readOnlyReason)
    const chat = await this.store.adoptNativeHistory(projectId, { ...native, ...(page.model ? { model: page.model } : {}) })
    return { chatId: chat.id }
  }
}

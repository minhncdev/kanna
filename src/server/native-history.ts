import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { open, opendir, realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { asRecord } from "../shared/json"
import { normalizeToolCall } from "../shared/tools"
import type { TranscriptEntry } from "../shared/types"
import type { GetSessionInfoOptions, GetSessionMessagesOptions, ListSessionsOptions, SDKSessionInfo, SessionMessage } from "@anthropic-ai/claude-agent-sdk"

import type { NativeHistoryProvider, NativeHistorySummary } from "../shared/native-history"
export type { NativeHistoryProvider, NativeHistorySummary } from "../shared/native-history"

export interface NativeHistoryPage {
  entries: TranscriptEntry[]
  /** Byte boundary in this source, not a client-supplied path. */
  before: number | null
  warnings: string[]
}

export interface NativeApiHistoryPage {
  entries: TranscriptEntry[]
  nextCursor: string | null
  warnings: string[]
  model?: string
  modelProvider?: string
  readOnlyReason?: string
}

type NativeSource = { summary: NativeHistorySummary; root: string; file: string }
type NativeRecord = { value: Record<string, unknown>; offset: number }
const HEAD_BYTES = 64 * 1024
const PAGE_BYTES = 2 * 1024 * 1024
const MAX_FILES = 20_000
const MAX_LINE_BYTES = 256 * 1024
const MAX_TEXT = 64 * 1024
const PAGE_RECORDS = 250

export async function canonicalNativeProject(cwd: string): Promise<string> {
  if (!path.isAbsolute(cwd)) throw new Error("Native history requires an absolute project path.")
  const canonical = await realpath(cwd)
  if (!(await stat(canonical)).isDirectory()) throw new Error("Native history project is not a directory.")
  return canonical
}

export function nativeHistoryIdentity(provider: NativeHistoryProvider, storeScope: string, sessionId: string): string {
  return `native-${createHash("sha256").update(JSON.stringify([provider, storeScope, sessionId])).digest("hex")}`
}

const NATIVE_STORE_DEFAULTS: Record<NativeHistoryProvider, () => string> = {
  codex: () => process.env.CODEX_HOME || path.join(homedir(), ".codex"),
  claude: () => process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"),
  qoder: () => process.env.QODER_CONFIG_DIR || path.join(homedir(), ".qoder"),
}

/** The store this process would resume from for a provider. */
export function nativeHistoryStoreRoot(provider: NativeHistoryProvider, configured?: string): string {
  return configured ?? NATIVE_STORE_DEFAULTS[provider]()
}

/** Revalidate persisted identity against this process's store before any native send. */
export async function assertNativeResumeIdentity(native: NativeHistorySummary, args: {
  provider: string; sessionToken: string | null; pendingForkSessionToken?: string | null; cwd: string
}, configuredStore?: string) {
  if (args.provider !== native.provider || args.sessionToken !== native.sessionId || args.pendingForkSessionToken) throw new Error("Native conversation identity changed. No new session was created.")
  let scope: string
  try { scope = await realpath(nativeHistoryStoreRoot(native.provider, configuredStore)) }
  catch { throw new Error("Native store is unavailable. Resume in its original native client.") }
  if (await canonicalNativeProject(args.cwd) !== native.cwd || scope !== native.storeScope
    || native.id !== nativeHistoryIdentity(native.provider, native.storeScope, native.sessionId)) throw new Error("Native project or store scope changed. Resume in its original native client.")
}

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === "string" ? value.slice(0, max) : ""
}

function time(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function jsonLines(buffer: Buffer, offset: number, final: boolean): { records: NativeRecord[]; malformed: boolean } {
  const records: NativeRecord[] = []
  let malformed = false
  let start = 0
  for (let end = 0; end <= buffer.length; end++) {
    if (end !== buffer.length && buffer[end] !== 10) continue
    if (end === buffer.length && !final) break
    if (end > start) {
      if (end - start > MAX_LINE_BYTES) malformed = true
      else {
        try {
          const value = asRecord(JSON.parse(buffer.toString("utf8", start, end)))
          if (value) records.push({ value, offset: offset + start })
          else malformed = true
        } catch { malformed = true }
      }
    }
    start = end + 1
  }
  return { records, malformed }
}

async function trustedOpen(root: string, file: string) {
  const resolved = await realpath(file)
  const relative = path.relative(root, resolved)
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
    throw new Error("Native history source is outside its store.")
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error("Native history source is not a regular file.")
    const current = await stat(resolved)
    if (await realpath(file) !== resolved || current.dev !== info.dev || current.ino !== info.ino) throw new Error("Native history source changed.")
    return { handle, info }
  } catch (error) { await handle.close(); throw error }
}

async function readRange(handle: Awaited<ReturnType<typeof open>>, start: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let total = 0
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, start + total)
    if (!bytesRead) break
    total += bytesRead
  }
  return buffer.subarray(0, total)
}

async function* sourceFiles(directory: string, depth: number, budget: { remaining: number }): AsyncGenerator<string> {
  if (budget.remaining <= 0) return
  try {
    const entries = await opendir(directory)
    for await (const entry of entries) {
      if (--budget.remaining < 0) break
      const file = path.join(directory, entry.name)
      if (entry.isDirectory() && depth > 0) yield* sourceFiles(file, depth - 1, budget)
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) yield file
    }
  } catch { /* A provider may rotate its store while a project opens. */ }
}

/** Only text crosses this boundary; images/base64 and raw provider objects stay in their native store. */
function contentText(value: unknown): string {
  if (typeof value === "string") return text(value)
  if (!Array.isArray(value)) return ""
  return value.filter((block) => ["text", "input_text", "output_text"].includes(asRecord(block)?.type as string))
    .map((block) => text(asRecord(block)?.text)).join("\n").slice(0, MAX_TEXT)
}

export function parseNativeHistory(provider: NativeHistoryProvider, records: readonly NativeRecord[], sessionId: string, fallbackTime = 0): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []
  for (const { value: row, offset } of records) {
    if (row.isSidechain === true) continue
    const payload = asRecord(row.payload) ?? {}
    const message = asRecord(row.message) ?? {}
    const createdAt = time(row.timestamp, fallbackTime)
    let part = 0
    const base = () => ({ _id: `${sessionId}:${typeof row.uuid === "string" ? row.uuid : offset}:${part++}`, createdAt })
    const addText = (role: unknown, content: unknown) => {
      const body = contentText(content)
      if (!body) return
      if (role === "user") entries.push({ ...base(), kind: "user_prompt", content: body })
      else if (role === "assistant") entries.push({ ...base(), kind: "assistant_text", text: body })
    }
    const addTool = (id: unknown, name: unknown, input: unknown) => {
      if (typeof id !== "string" || typeof name !== "string") return
      let parsed = input
      if (typeof input === "string") { try { parsed = JSON.parse(input) } catch { parsed = { arguments: text(input) } } }
      entries.push({ ...base(), kind: "tool_call", tool: normalizeToolCall({ toolId: id, toolName: name, input: safeToolInput(asRecord(parsed) ?? {}) }) })
    }
    const addResult = (id: unknown, content: unknown, isError?: boolean) => {
      if (typeof id !== "string") return
      entries.push({ ...base(), kind: "tool_result", toolId: id, content: contentText(content), ...(isError ? { isError: true } : {}) })
    }
    if (provider === "codex") {
      if (row.type !== "response_item") continue
      if (payload.type === "message") addText(payload.role, payload.content)
      else if (payload.type === "function_call") addTool(payload.call_id, payload.name, payload.arguments)
      else if (payload.type === "custom_tool_call") addTool(payload.call_id, payload.name, { input: text(payload.input) })
      else if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") addResult(payload.call_id, payload.output)
    } else if (row.type === "system" && (message.subtype === "compact_boundary" || row.subtype === "compact_boundary")) {
      entries.push({ ...base(), kind: "compact_boundary" })
    } else if (row.type === "user" || row.type === "assistant") {
      addText(row.type, message.content)
      if (Array.isArray(message.content)) for (const raw of message.content) {
        const block = asRecord(raw)
        if (block?.type === "tool_use") addTool(block.id, block.name, block.input)
        else if (block?.type === "tool_result") addResult(block.tool_use_id, block.content, block.is_error === true)
      }
    }
  }
  return entries
}

function nativeMessageChain(records: NativeRecord[], expectedParent?: string | null): { records: NativeRecord[]; parent?: string | null } {
  if (expectedParent === null) return { records: [], parent: null }
  const byId = new Map(records.filter(({ value }) => typeof value.uuid === "string" && value.isSidechain !== true)
    .map((record) => [record.value.uuid as string, record]))
  const leaf = records.map(({ value }) => value).reverse().find((value) => value.type === "active-leaf")
  if (expectedParent === undefined && leaf?.leafUuid === null) return { records: [], parent: null }
  let current = expectedParent ?? (typeof leaf?.leafUuid === "string" ? leaf.leafUuid : [...byId.keys()].at(-1))
  if (!current) return { records }
  const chain: NativeRecord[] = []
  const visited = new Set<string>()
  while (current && !visited.has(current)) {
    visited.add(current)
    const record = byId.get(current)
    if (!record) return { records: chain.reverse(), parent: current }
    chain.push(record)
    const parent = record.value.logicalParentUuid ?? record.value.parentUuid
    current = typeof parent === "string" ? parent : undefined
  }
  return { records: chain.reverse(), parent: null }
}

function safeToolInput(input: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const safe: Record<string, unknown> = {}
  if (depth > 6) return safe
  for (const [key, value] of Object.entries(input).slice(0, 100)) {
    if (/base64|image|data|token|secret|password|authorization/i.test(key)) continue
    if (typeof value === "string") safe[key] = text(value)
    else if (typeof value === "number" || typeof value === "boolean" || value === null) safe[key] = value
    else if (Array.isArray(value)) safe[key] = value.slice(0, 100).map((item) => typeof item === "string" ? text(item) : asRecord(item) ? safeToolInput(item as Record<string, unknown>, depth + 1) : null)
    else if (asRecord(value)) safe[key] = safeToolInput(value as Record<string, unknown>, depth + 1)
  }
  return safe
}

/** Server-owned catalog: callers supply a selected project and opaque id, never a transcript path. */
export class NativeHistoryCatalog {
  private readonly sources = new Map<string, NativeSource>()
  private readonly pages = new Map<string, { parent?: string | null; revision: string }>()

  constructor(private readonly stores: Partial<Record<NativeHistoryProvider, string>> = {
    codex: process.env.CODEX_HOME || path.join(homedir(), ".codex"),
    qoder: process.env.QODER_CONFIG_DIR || path.join(homedir(), ".qoder"),
  }) {}

  async scan(projectPath: string, known: readonly { provider: string | null; sessionToken: string | null; storeScope?: string }[] = []): Promise<NativeHistorySummary[]> {
    const cwd = await canonicalNativeProject(projectPath)
    const found = new Map<string, NativeSource>()
    // Claude histories use the SDK's chain-aware reader below, never the raw-file fallback.
    for (const provider of ["codex", "qoder"] as const) {
      const configured = this.stores[provider]
      if (!configured) continue
      let root: string
      try { root = await realpath(configured) } catch { continue }
      const titles = new Map<string, { title: string; updatedAt: number }>()
      if (provider === "codex") {
        try {
          const { handle, info } = await trustedOpen(root, path.join(root, "session_index.jsonl"))
          try {
            const start = Math.max(0, info.size - PAGE_BYTES)
            const buffer = await readRange(handle, start, info.size - start)
            const skip = start ? buffer.indexOf(10) + 1 : 0
            for (const { value } of jsonLines(buffer.subarray(skip), start + skip, true).records) {
              if (typeof value.id === "string") titles.set(value.id, { title: text(value.thread_name, 160), updatedAt: time(value.updated_at, 0) })
            }
          } finally { await handle.close() }
        } catch { /* The optional index can lag native rollouts or end with a partial write. */ }
      }
      const directories = provider === "codex" ? ["sessions", "archived_sessions"] : ["projects"]
      const budget = { remaining: MAX_FILES }
      for (const directory of directories) for await (const file of sourceFiles(path.join(root, directory), provider === "codex" ? 4 : 1, budget)) {
        try {
          const source = await this.metadata(provider, root, file, cwd)
          if (!source) continue
          const indexed = titles.get(source.summary.sessionId)
          if (indexed?.title) source.summary.title = indexed.title
          if (indexed) source.summary.updatedAt = Math.max(source.summary.updatedAt, indexed.updatedAt)
          const previous = found.get(source.summary.id)
          if (!previous || source.summary.updatedAt > previous.summary.updatedAt) found.set(source.summary.id, source)
        } catch { /* Corrupt/removed native sessions never prevent other histories from opening. */ }
      }
    }
    for (const [id, source] of this.sources) if (source.summary.cwd === cwd) {
      this.sources.delete(id)
      for (const key of this.pages.keys()) if (key.startsWith(`${id}:`)) this.pages.delete(key)
    }
    for (const [id, source] of found) this.sources.set(id, source)
    return [...found.values()].map(({ summary }) => summary).filter((summary) => !known.some((chat) =>
      chat.provider === summary.provider && chat.sessionToken === summary.sessionId && (!chat.storeScope || chat.storeScope === summary.storeScope),
    )).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  }

  private async metadata(provider: NativeHistoryProvider, root: string, file: string, cwd: string): Promise<NativeSource | null> {
    const { handle, info } = await trustedOpen(root, file)
    try {
      const head = await readRange(handle, 0, Math.min(HEAD_BYTES, info.size))
      const { records } = jsonLines(head, 0, info.size <= HEAD_BYTES)
      const meta = provider === "codex" ? records.find(({ value }) => value.type === "session_meta")?.value : records.find(({ value }) => typeof value.cwd === "string" && value.isSidechain !== true)?.value
      const payload = provider === "codex" ? asRecord(meta?.payload) : meta
      if (!payload || typeof payload.cwd !== "string" || await canonicalNativeProject(payload.cwd) !== cwd) return null
      const sessionId = provider === "codex" ? payload.id : payload.sessionId
      if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256 || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) return null
      const prompt = records.find(({ value }) => value.type === "user")?.value
      const tailStart = Math.max(0, info.size - HEAD_BYTES)
      const tailBuffer = tailStart ? await readRange(handle, tailStart, info.size - tailStart) : head
      const tailSkip = tailStart ? tailBuffer.indexOf(10) + 1 : 0
      const tail = jsonLines(tailBuffer.subarray(tailSkip), tailStart + tailSkip, true).records
      const titleRecords = [...records, ...tail].map(({ value }) => value).reverse()
      const custom = ["custom-title", "summary", "ai-title"].map((type) => titleRecords.find((value) => value.type === type)).find(Boolean)
      const title = text(custom?.customTitle || custom?.summary || custom?.aiTitle || payload.title || payload.name || contentText(asRecord(prompt?.message)?.content), 160).replace(/\s+/g, " ").trim()
      const model = [...records, ...tail].reverse().map(({ value }) => text(asRecord(value.message)?.model || asRecord(value.payload)?.model, 160)).find(Boolean)
      const id = nativeHistoryIdentity(provider, root, sessionId)
      const archived = provider === "codex" && path.relative(root, file).split(path.sep)[0] === "archived_sessions"
      return { root, file, summary: {
        id, provider, sessionId, storeScope: root, cwd,
        title: title || `${provider === "codex" ? "Codex" : provider === "claude" ? "Claude" : "Qoder"} · ${sessionId.slice(0, 8)}`,
        createdAt: time(meta?.timestamp, info.birthtimeMs || info.mtimeMs), updatedAt: info.mtimeMs,
        ...(model ? { model } : {}), ...(typeof payload.model_provider === "string" ? { modelProvider: text(payload.model_provider, 160) } : {}),
        resume: provider === "codex" ? "read-only" : "confirmation-required",
        reason: archived ? "Archived native session. Restore it in Codex before resuming here." : provider === "codex"
          ? "Legacy rollout preview only. Verify this session through Codex indexed history before resuming."
          : "External session activity cannot be established. Stop it in the native app before resuming here.",
      } }
    } finally { await handle.close() }
  }

  async read(projectPath: string, id: string, before?: number): Promise<NativeHistoryPage> {
    const cwd = await canonicalNativeProject(projectPath)
    const source = this.sources.get(id)
    if (!source || source.summary.cwd !== cwd) throw new Error("Native history is not in this project's catalog. Refresh histories first.")
    const { handle, info } = await trustedOpen(source.root, source.file)
    try {
      const revision = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
      const pageState = before === undefined ? undefined : this.pages.get(`${id}:${before}`)
      if (before !== undefined && (!pageState || pageState.revision !== revision)) throw new Error("Native history changed or page expired. Refresh histories first.")
      const head = jsonLines(await readRange(handle, 0, Math.min(HEAD_BYTES, info.size)), 0, info.size <= HEAD_BYTES).records
      const meta = source.summary.provider === "codex" ? asRecord(head.find(({ value }) => value.type === "session_meta")?.value.payload)
        : head.find(({ value }) => typeof value.cwd === "string" && value.isSidechain !== true)?.value
      if (!meta || (meta.id ?? meta.sessionId) !== source.summary.sessionId || typeof meta.cwd !== "string" || await canonicalNativeProject(meta.cwd) !== cwd) {
        throw new Error("Native history identity changed. Refresh histories first.")
      }
      if (before !== undefined && (!Number.isSafeInteger(before) || before < 0 || before > info.size)) throw new Error("Invalid native history page.")
      const end = before ?? info.size
      const start = Math.max(0, end - PAGE_BYTES)
      const buffer = await readRange(handle, start, end - start)
      const skip = start > 0 ? buffer.indexOf(10) + 1 : 0
      if (start > 0 && (!skip || skip === buffer.length)) {
        this.pages.set(`${id}:${start}`, { revision })
        return { entries: [], before: start, warnings: ["Oversized native record skipped."] }
      }
      const parsed = jsonLines(buffer.subarray(skip), start + skip, true)
      const selected = parsed.records.slice(-PAGE_RECORDS)
      const chain = source.summary.provider !== "codex" ? nativeMessageChain(selected, pageState?.parent) : { records: selected, parent: undefined }
      const boundary = selected[0]?.offset ?? start + skip
      const nextBefore = boundary > 0 ? boundary : null
      const after = await handle.stat()
      if (`${after.dev}:${after.ino}:${after.size}:${after.mtimeMs}:${after.ctimeMs}` !== revision) throw new Error("Native history changed while reading. Refresh histories first.")
      if (nextBefore !== null) this.pages.set(`${id}:${nextBefore}`, { parent: chain.parent, revision })
      const entries = parseNativeHistory(source.summary.provider, chain.records, source.summary.sessionId, source.summary.createdAt)
      const warnings: string[] = []
      if (parsed.malformed) warnings.push("Malformed, partial or oversized native records were skipped.")
      if (chain.parent && nextBefore === null) warnings.push("Native conversation has a missing parent record; only its recoverable chain is shown.")
      if (nextBefore !== null) warnings.push("Older native history is available.")
      return { entries, before: nextBefore, warnings }
    } finally { await handle.close() }
  }
}

type ClaudeHistorySdk = {
  listSessions(options: ListSessionsOptions): Promise<SDKSessionInfo[]>
  getSessionInfo(sessionId: string, options: GetSessionInfoOptions): Promise<SDKSessionInfo | undefined>
  getSessionMessages(sessionId: string, options: GetSessionMessagesOptions): Promise<SessionMessage[]>
}

/** SDK owns Claude's parent-chain/compaction semantics; no transcript file path reaches the client. */
export class ClaudeNativeHistory {
  private readonly sessions = new Map<string, NativeHistorySummary>()

  constructor(private readonly sdk: () => Promise<ClaudeHistorySdk> = () => import("@anthropic-ai/claude-agent-sdk"),
    private readonly root = process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude")) {}

  async list(projectPath: string, options: { offset?: number; limit?: number } = {}): Promise<{ sessions: NativeHistorySummary[]; nextOffset: number | null }> {
    const cwd = await canonicalNativeProject(projectPath)
    const { offset = 0, limit = 100 } = options
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_FILES || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid native history page.")
    let root: string
    try { root = await realpath(this.root) } catch { return { sessions: [], nextOffset: null } }
    let found: SDKSessionInfo[]
    try { found = await (await this.sdk()).listSessions({ dir: cwd, includeWorktrees: false, includeProgrammatic: true, offset, limit }) }
    catch { throw new Error("Claude native session listing failed. Existing Kanna chats are unchanged.") }
    if (offset === 0) for (const [id, session] of this.sessions) if (session.cwd === cwd) this.sessions.delete(id)
    const sessions: NativeHistorySummary[] = []
    for (const info of found.slice(0, limit)) {
      // SDK may return ambiguous encoded project directories; require exact canonical cwd evidence.
      if (typeof info.cwd !== "string") continue
      try { if (await canonicalNativeProject(info.cwd) !== cwd) continue } catch { continue }
      if (!/^[a-zA-Z0-9_-]{1,256}$/.test(info.sessionId)) continue
      const summary: NativeHistorySummary = {
        id: nativeHistoryIdentity("claude", root, info.sessionId), provider: "claude", sessionId: info.sessionId, storeScope: root, cwd,
        title: text(info.customTitle || info.summary || info.firstPrompt || "Claude session", 160),
        createdAt: time(info.createdAt, info.lastModified), updatedAt: info.lastModified,
        resume: "confirmation-required", reason: "External Claude activity cannot be established. Stop the native session before resuming here.",
      }
      this.sessions.set(summary.id, summary)
      sessions.push(summary)
    }
    return { sessions, nextOffset: found.length >= limit && offset + limit <= MAX_FILES ? offset + limit : null }
  }

  async read(projectPath: string, id: string, cursor?: string): Promise<NativeApiHistoryPage> {
    const cwd = await canonicalNativeProject(projectPath)
    const summary = this.sessions.get(id)
    if (!summary || summary.cwd !== cwd) throw new Error("Claude history is not in this project's catalog. Refresh histories first.")
    const sdk = await this.sdk()
    let info: SDKSessionInfo | undefined
    try { info = await sdk.getSessionInfo(summary.sessionId, { dir: cwd }) } catch { throw new Error("Claude native session metadata could not be read.") }
    if (!info || info.sessionId !== summary.sessionId || !info.cwd || await canonicalNativeProject(info.cwd) !== cwd) throw new Error("Claude native session is missing or changed projects. Refresh histories first.")
    // SDK reads the chain before slicing. Bound its source until it exposes a streaming history reader.
    if (info.fileSize === undefined || info.fileSize > 32 * 1024 * 1024) throw new Error("Claude native transcript exceeds the bounded SDK reader or has no size metadata. Open it in Claude Code; Kanna did not change it.")
    const revision = `${info.lastModified}:${info.fileSize}`
    let offset = 0
    if (cursor !== undefined) {
      if (typeof cursor !== "string" || cursor.length > 100) throw new Error("Invalid Claude history cursor.")
      const match = /^(\d+):(.*)$/.exec(cursor)
      if (!match || match[2] !== revision) throw new Error("Claude native history changed. Refresh histories first.")
      offset = Number(match[1])
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_FILES) throw new Error("Invalid Claude history cursor.")
    }
    let messages: SessionMessage[]
    try { messages = await sdk.getSessionMessages(summary.sessionId, { dir: cwd, offset, limit: 100, includeSystemMessages: true }) }
    catch { throw new Error("Claude native transcript could not be read. No new session was created.") }
    let after: SDKSessionInfo | undefined
    try { after = await sdk.getSessionInfo(summary.sessionId, { dir: cwd }) } catch { throw new Error("Claude native metadata changed while reading. Refresh histories first.") }
    if (!after || after.lastModified !== info.lastModified || after.fileSize !== info.fileSize) throw new Error("Claude native history changed while reading. Refresh histories first.")
    const records = messages.slice(0, 100).filter((message) => message.session_id === summary.sessionId)
      .map((message, index) => ({ offset: offset + index, value: { ...message, timestamp: asRecord(message)?.timestamp } }))
    const warnings = records.some(({ value }) => value.timestamp === undefined) ? ["Claude SDK omitted some message timestamps; session creation time is shown for those entries."] : []
    const model = records.map(({ value }) => text(asRecord(value.message)?.model, 160)).reverse().find(Boolean)
    return { entries: parseNativeHistory("claude", records, summary.sessionId, summary.createdAt), nextCursor: messages.length >= 100 && offset + 100 <= MAX_FILES ? `${offset + 100}:${revision}` : null, warnings, ...(model ? { model } : {}) }
  }
}

type CodexHistoryRequest = (method: "thread/list" | "thread/read" | "thread/turns/list", params: Record<string, unknown>, cwd?: string) => Promise<unknown>

/** Read-only RPC surface. Integration must supply an initialized app-server, not start/resume a thread to list it. */
export class CodexNativeHistory {
  private readonly sessions = new Map<string, NativeHistorySummary>()

  constructor(private readonly request: CodexHistoryRequest, private readonly root = process.env.CODEX_HOME || path.join(homedir(), ".codex")) {}

  async list(projectPath: string, options: { cursor?: string; archived?: boolean } = {}): Promise<{ sessions: NativeHistorySummary[]; nextCursor: string | null }> {
    const cwd = await canonicalNativeProject(projectPath)
    if (options.cursor !== undefined && (typeof options.cursor !== "string" || options.cursor.length > 4096)) throw new Error("Invalid Codex history cursor.")
    const root = await realpath(this.root)
    let response: Record<string, unknown> | null
    try {
      response = asRecord(await this.request("thread/list", { cwd, cursor: options.cursor ?? null, limit: 100, sortKey: "updated_at", sortDirection: "desc",
        useStateDbOnly: true, modelProviders: [], sourceKinds: ["cli", "vscode", "exec", "appServer", "subAgent", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "unknown"], archived: options.archived ?? false }, cwd))
    } catch { throw new Error("Codex indexed history listing is unavailable. No rollout repair or new session was requested.") }
    if (!response || !Array.isArray(response.data) || response.data.length > 100) throw new Error("Invalid Codex history listing.")
    const sessions: NativeHistorySummary[] = []
    for (const raw of response.data) {
      const thread = asRecord(raw)
      if (!thread || typeof thread.id !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(thread.id) || typeof thread.cwd !== "string") continue
      try { if (await canonicalNativeProject(thread.cwd) !== cwd) continue } catch { continue }
      const busy = asRecord(thread.status)?.type === "active"
      const summary: NativeHistorySummary = {
        id: nativeHistoryIdentity("codex", root, thread.id), provider: "codex", sessionId: thread.id, storeScope: root, cwd,
        title: text(thread.name || thread.preview || "Codex session", 160), createdAt: time(thread.createdAt, 0) * 1000, updatedAt: time(thread.updatedAt, 0) * 1000,
        ...(typeof thread.model === "string" ? { model: text(thread.model, 160) } : {}), ...(typeof thread.modelProvider === "string" ? { modelProvider: text(thread.modelProvider, 160) } : {}),
        resume: busy || options.archived ? "read-only" : "confirmation-required",
        reason: busy ? "Codex reports this session as active. Stop it in its native client before resuming here."
          : options.archived ? "Archived native session. Restore it in Codex before resuming here."
            : "External Codex activity is not fully known. Stop its native client before resuming; writer-lock errors must not create a new thread.",
      }
      this.sessions.set(summary.id, summary)
      if (!sessions.some((entry) => entry.id === summary.id)) sessions.push(summary)
    }
    return { sessions, nextCursor: typeof response.nextCursor === "string" ? response.nextCursor : null }
  }

  async read(projectPath: string, id: string, cursor?: string): Promise<NativeApiHistoryPage> {
    const cwd = await canonicalNativeProject(projectPath)
    const summary = this.sessions.get(id)
    if (!summary || summary.cwd !== cwd) throw new Error("Codex history is not in this project's catalog. Refresh histories first.")
    if (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 4096)) throw new Error("Invalid Codex history cursor.")
    let response: Record<string, unknown> | null
    let readOnlyReason: string | undefined
    try {
      const thread = asRecord(asRecord(await this.request("thread/read", { threadId: summary.sessionId, includeTurns: false }, cwd))?.thread)
      if (!thread || thread.id !== summary.sessionId || typeof thread.cwd !== "string" || await canonicalNativeProject(thread.cwd) !== cwd) throw new Error()
      if (asRecord(thread.status)?.type === "active") readOnlyReason = "Codex reports this native session as active. Reading is allowed; stop its native writer before resuming."
      response = asRecord(await this.request("thread/turns/list", { threadId: summary.sessionId, cursor: cursor ?? null, limit: 5, sortDirection: "desc", itemsView: "full" }, cwd))
    } catch { throw new Error("Codex native transcript is unavailable or changed projects. No session was started or resumed.") }
    if (!response || !Array.isArray(response.data) || response.data.length > 5) throw new Error("Invalid Codex native transcript page.")
    const entries: TranscriptEntry[] = []
    const warnings: string[] = []
    const items: Record<string, unknown>[] = []
    for (const raw of [...response.data].reverse()) {
      const turn = asRecord(raw)
      if (!Array.isArray(turn?.items)) { warnings.push("Native Codex turn omitted its saved items."); continue }
      // shortcut: cap each full turn at 250 items; use thread/items/list when the native server implements it.
      if (turn.items.length > PAGE_RECORDS) warnings.push("Large native turn limited to its last 250 items. Open the full turn in Codex.")
      for (const value of turn.items.slice(-PAGE_RECORDS)) {
        const item = asRecord(value)
        items.push({ item, startedAtMs: item?.startedAtMs ?? (typeof turn.startedAt === "number" ? turn.startedAt * 1000 : undefined), completedAtMs: item?.completedAtMs })
      }
    }
    for (const raw of items) {
      const wrapper = asRecord(raw)
      const item = asRecord(wrapper?.item)
      if (!item || typeof item.id !== "string") { warnings.push("Malformed Codex history item skipped."); continue }
      const createdAt = time(wrapper?.startedAtMs ?? item.startedAtMs, summary.createdAt)
      const base = { _id: `${summary.sessionId}:${item.id}`, createdAt }
      if (item.type === "userMessage") entries.push({ ...base, kind: "user_prompt", content: contentText(item.content) })
      else if (item.type === "agentMessage") entries.push({ ...base, kind: "assistant_text", text: text(item.text) })
      else if (item.type === "commandExecution" || item.type === "mcpToolCall" || item.type === "dynamicToolCall" || item.type === "fileChange") {
        const toolName = item.type === "commandExecution" ? "Bash" : item.type === "mcpToolCall" ? `mcp__${text(item.server, 100)}__${text(item.tool, 100)}` : item.type === "fileChange" ? "Native file changes" : text(item.tool, 100)
        const input = item.type === "commandExecution" ? { command: text(item.command) } : item.type === "fileChange" ? { changes: item.changes } : asRecord(item.arguments) ?? {}
        entries.push({ ...base, kind: "tool_call", tool: normalizeToolCall({ toolId: item.id, toolName, input: safeToolInput(input) }) })
        const output = item.type === "commandExecution" ? text(item.aggregatedOutput) : contentText(asRecord(item.result)?.content || item.contentItems || asRecord(item.error)?.message)
        if (output) entries.push({ ...base, _id: `${base._id}:result`, createdAt: time(wrapper?.completedAtMs ?? item.completedAtMs, createdAt), kind: "tool_result", toolId: item.id, content: output, ...(item.status === "failed" || item.success === false || item.error ? { isError: true } : {}) })
      } else if (item.type === "contextCompaction") entries.push({ ...base, kind: "compact_boundary" })
      else if (item.type !== "reasoning") warnings.push(`Unsupported native Codex item: ${text(item.type, 80)}.`)
      if (wrapper?.outputDeferred === true) warnings.push("Some saved native tool output was deferred.")
    }
    return { entries, nextCursor: typeof response.nextCursor === "string" ? response.nextCursor : null, warnings: [...new Set(warnings)], ...(summary.model ? { model: summary.model } : {}), ...(summary.modelProvider ? { modelProvider: summary.modelProvider } : {}), ...(readOnlyReason ? { readOnlyReason } : {}) }
  }
}

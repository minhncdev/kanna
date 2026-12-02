import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { open, realpath } from "node:fs/promises"
import path from "node:path"
import { createInterface } from "node:readline"
import { fileTypeFromBuffer } from "file-type"
import * as acp from "@agentclientprotocol/sdk"
import { zCreateElicitationRequest, zRequestPermissionRequest, zSessionNotification } from "@agentclientprotocol/sdk/dist/schema/zod.gen"
import { asRecord } from "../shared/json"
import { normalizeToolCall } from "../shared/tools"
import { APP_VERSION } from "../shared/branding"
import { z } from "zod"
import { isImageAttachment, providerAttachmentError, type ChatAttachment, type AskUserQuestionItem, type TranscriptEntry } from "../shared/types"
import { AsyncQueue } from "./async-queue"
import type { CursorChildProcess } from "./cursor-cli"
import type { HarnessEvent, HarnessToolRequest, HarnessTurn } from "./harness-types"
import { resolveCommandPath } from "./process-utils"
import { getProjectUploadDir } from "./paths"
import { timestamped } from "./transcript"

export interface StartQoderTurnArgs {
  cwd: string
  content: string
  attachments?: readonly ChatAttachment[]
  model: string
  sessionToken: string | null
  disablePreconfiguredMcp?: boolean
  onToolRequest?: (request: HarnessToolRequest, signal?: AbortSignal) => Promise<unknown>
  onModels?: (models: acp.SessionModelState) => void
  /** Handshake only: never create/resume a session or send a prompt. */
  imagePreflight?: boolean
}

type UnstampedEntry = TranscriptEntry extends infer T ? T extends TranscriptEntry ? Omit<T, "_id" | "createdAt"> : never : never

type SpawnQoder = (args: { cwd: string; argv: string[] }) => CursorChildProcess

/** Only uploaded, regular files within this project may cross the native-image boundary. */
export async function readQoderImages(cwd: string, attachments: readonly ChatAttachment[]): Promise<acp.ContentBlock[]> {
  const error = providerAttachmentError("qoder", attachments)
  if (error) throw new Error(error)
  const images = attachments.filter(isImageAttachment)
  if (!images.length) return []
  const blocks: acp.ContentBlock[] = []
  for (const image of images) {
    let handle: Awaited<ReturnType<typeof open>> | undefined
    try {
      const projectRoot = await realpath(cwd)
      const uploadRoot = getProjectUploadDir(projectRoot)
      const absolutePath = path.resolve(image.absolutePath)
      const expectedPath = path.resolve(cwd, image.relativePath)
      if (!path.isAbsolute(image.absolutePath) || absolutePath !== expectedPath
        || await realpath(path.dirname(absolutePath)) !== uploadRoot
        || await realpath(absolutePath) !== path.join(uploadRoot, path.basename(absolutePath))) {
        throw new Error()
      }
      handle = await open(path.join(uploadRoot, path.basename(absolutePath)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = await handle.stat()
      if (!info.isFile() || info.size !== image.size) throw new Error()
      // Bound reads even if the file grows after stat; never read arbitrary-size host files.
      const bytes = Buffer.alloc(image.size + 1)
      let length = 0
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null)
        if (!bytesRead) break
        length += bytesRead
      }
      if (length !== image.size) throw new Error()
      const data = bytes.subarray(0, length)
      const detected = await fileTypeFromBuffer(data)
      if (detected?.mime !== image.mimeType.toLowerCase()) throw new Error()
      blocks.push({ type: "image", mimeType: detected.mime, data: data.toString("base64") })
    } catch {
      throw new Error("Qoder image could not be read or validated. Reattach a PNG, JPEG, GIF or WebP from this project's uploads.")
    } finally {
      await handle?.close()
    }
  }
  return blocks
}

/** SDK's NDJSON decoder logs malformed native output verbatim. Fail privately instead. */
function qoderStream(child: CursorChildProcess): acp.Stream {
  const pending = new Set<string | number | null>()
  const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity })
  return {
    readable: new ReadableStream<acp.AnyMessage>({
      async start(controller) {
        try {
          for await (const line of lines) {
            if (!line.trim()) continue
            const message = asRecord(JSON.parse(line))
            if (!message || message.jsonrpc !== "2.0") throw new Error()
            if ("method" in message) {
              if ((message.method === acp.CLIENT_METHODS.session_update) === ("id" in message)) throw new Error()
              const schema = message.method === acp.CLIENT_METHODS.session_update ? zSessionNotification
                : message.method === acp.CLIENT_METHODS.session_request_permission ? zRequestPermissionRequest
                  : message.method === acp.CLIENT_METHODS.elicitation_create ? zCreateElicitationRequest : null
              if (!schema || !schema.safeParse(message.params).success) throw new Error()
            } else {
              const id = message.id
              if ((typeof id !== "string" && typeof id !== "number" && id !== null) || !pending.delete(id)) throw new Error()
              if (!("result" in message) && !(typeof asRecord(message.error)?.code === "number" && typeof asRecord(message.error)?.message === "string")) throw new Error()
            }
            controller.enqueue(message as acp.AnyMessage)
          }
          controller.close()
        } catch {
          controller.error(new Error("Invalid Qoder ACP output."))
        } finally {
          lines.close()
        }
      },
      cancel() { lines.close() },
    }),
    writable: new WritableStream<acp.AnyMessage>({
      write(message) {
        if ("method" in message && "id" in message) pending.add(message.id)
        return new Promise<void>((resolve, reject) => {
          child.stdin!.write(`${JSON.stringify(message)}\n`, (error) => error ? reject(new Error("Could not write Qoder ACP request.")) : resolve())
        })
      },
    }),
  }
}

/** Native ACP owns filesystem/tools; Kanna never advertises host execution RPCs. */
function spawnQoder(args: { cwd: string; argv: string[] }): CursorChildProcess {
  const binary = resolveCommandPath("qoder") ?? resolveCommandPath("qodercli")
  if (!binary) throw new Error("Qoder CLI not found. Install it and run qoder login.")
  const child = spawn(binary, args.argv, { cwd: args.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" })
  const kill = child.kill.bind(child)
  child.kill = (signal = "SIGTERM") => {
    if (process.platform !== "win32" && child.pid) {
      try { process.kill(-child.pid, signal); return true } catch { /* Already exited. */ }
    }
    return kill(signal)
  }
  return child
}

function qoderToolName(tool: acp.ToolCallUpdate): string {
  const input = asRecord(tool.rawInput) ?? {}
  if (tool.kind === "execute" && typeof input.command === "string") return "Bash"
  if (tool.kind === "read" && typeof input.file_path === "string") return "Read"
  if (tool.kind === "edit" && typeof input.file_path === "string") return typeof input.old_string === "string" ? "Edit" : "Write"
  return tool.title ?? "Qoder tool"
}

/** Translate ACP forms into the existing question UI and validate every reply. */
export function qoderForm(schema: acp.ElicitationSchema) {
  const entries = Object.entries(schema.properties ?? {})
  if (!entries.length) return null
  const questions: AskUserQuestionItem[] = entries.map(([id, field]) => {
    const options = field.type === "string"
      ? field.oneOf?.map((option) => ({ label: option.const, description: option.title ?? undefined })) ?? field.enum?.map((label) => ({ label }))
      : field.type === "array"
        ? ("anyOf" in field.items ? field.items.anyOf.map((option) => ({ label: option.const, description: option.title ?? undefined })) : field.items.enum.map((label) => ({ label })))
        : field.type === "boolean" ? [{ label: "true" }, { label: "false" }] : undefined
    return { id, question: field.description ?? field.title ?? id, options, multiSelect: field.type === "array" }
  })
  // ponytail: comma-separated UI cannot round-trip these labels; use structured answers to support them.
  if (questions.some((question) => question.multiSelect && question.options?.some((option) => option.label.includes(", ")))) return null
  const validator = z.fromJSONSchema(JSON.parse(JSON.stringify({ ...schema, type: "object" }, (_, value) => value === null ? undefined : value)))
  return {
    questions,
    parse(value: unknown): Record<string, acp.ElicitationContentValue> {
      const answers = asRecord(asRecord(value)?.answers)
      if (!answers) throw new Error("Answer the Qoder questions.")
      const content = Object.fromEntries(entries.map(([id, field]) => {
        const answer = answers[id]
        if (!Array.isArray(answer) || answer.some((item) => typeof item !== "string")) throw new Error("Invalid Qoder answer.")
        if (field.type !== "array" && answer.length !== 1) throw new Error("Choose one answer.")
        const text = answer[0]
        return [id, field.type === "array" ? answer : field.type === "boolean" ? (text === "true" ? true : text === "false" ? false : text) : field.type === "number" || field.type === "integer" ? (text?.trim() ? Number(text) : text) : text]
      }))
      return validator.parse(content) as Record<string, acp.ElicitationContentValue>
    },
  }
}

export class QoderAcpManager {
  constructor(private readonly spawnAgent: SpawnQoder = spawnQoder) {}

  private imageSupport?: { expiresAt: number; check: Promise<void> }

  async checkImageSupport(cwd: string): Promise<void> {
    // Bound the cache so updating the executable does not require restarting Kanna.
    if (!this.imageSupport || this.imageSupport.expiresAt <= Date.now()) {
      const check = (async () => {
        const turn = await this.startTurn({ cwd, content: "", model: "default", sessionToken: null, disablePreconfiguredMcp: true, imagePreflight: true })
        try {
          for await (const event of turn.stream) {
            if (event.entry?.kind === "result" && event.entry.isError) throw new Error(event.entry.result)
          }
        } finally { turn.close() }
      })()
      this.imageSupport = { expiresAt: Date.now() + 60_000, check }
    }
    await this.imageSupport.check
  }

  async startTurn(args: StartQoderTurnArgs): Promise<HarnessTurn> {
    const images = await readQoderImages(args.cwd, args.attachments ?? [])
    const queue = new AsyncQueue<HarnessEvent>()
    const abort = new AbortController()
    let child: CursorChildProcess | undefined
    let connection: acp.ClientSideConnection | undefined
    let sessionId: string | undefined
    let canClose = false
    let replaying = true
    let finished = false
    let stopping = false
    let resolveFinished!: () => void
    const finishedPromise = new Promise<void>((resolve) => { resolveFinished = resolve })
    const startedAt = Date.now()
    const safeErrors = new Set([
      "Unsupported Qoder ACP protocol version.",
      "This Qoder CLI does not support ACP image prompts. Update Qoder or choose another provider.",
      "This Qoder CLI cannot resume ACP sessions. Start a new chat or update Qoder.",
      "Qoder ACP does not advertise its safe default mode. Update Qoder.",
      "Selected Qoder model is unavailable. Choose a model from the live catalog.",
      "Qoder CLI not found. Install it and run qoder login.",
    ])
    const tools = new Map<string, acp.ToolCallUpdate>()
    const completed = new Set<string>()
    const emittedTools = new Set<string>()
    let text: Extract<TranscriptEntry, { kind: "assistant_text" }> | undefined
    const flushText = () => {
      if (text) queue.push({ type: "transcript", entry: text })
      text = undefined
    }
    const emit = (entry: UnstampedEntry) => { flushText(); queue.push({ type: "transcript", entry: timestamped(entry) }) }
    const emitTool = (tool: acp.ToolCallUpdate) => {
      if (emittedTools.has(tool.toolCallId)) return
      emittedTools.add(tool.toolCallId)
      emit({ kind: "tool_call", tool: normalizeToolCall({ toolName: qoderToolName(tool), toolId: tool.toolCallId, input: asRecord(tool.rawInput) ?? {} }) })
    }
    const stop = () => {
      if (stopping) return
      stopping = true
      abort.abort()
      child?.kill("SIGTERM")
      // The group can outlive its leader and all inherited stdio pipes.
      const kill = setTimeout(() => child?.kill("SIGKILL"), 1500)
      kill.unref()
    }
    const finish = (error?: string, cancelled = false) => {
      if (finished) return
      finished = true
      for (const tool of tools.values()) emitTool(tool)
      emit({ kind: "result", subtype: cancelled ? "cancelled" : error ? "error" : "success", isError: Boolean(error), result: error ?? "", durationMs: Date.now() - startedAt })
      queue.finish()
      resolveFinished()
    }
    const ask = async (request: HarnessToolRequest): Promise<unknown> => {
      if (!args.onToolRequest || abort.signal.aborted) return null
      emit({ kind: "tool_call", tool: request.tool })
      let onAbort!: () => void
      const timeout = setTimeout(() => { finish("Qoder approval timed out."); stop() }, 300_000)
      timeout.unref()
      try {
        return await Promise.race([
          args.onToolRequest(request, abort.signal),
          new Promise<null>((resolve) => {
            onAbort = () => resolve(null)
            abort.signal.addEventListener("abort", onAbort, { once: true })
          }),
        ])
      } catch {
        return null
      } finally {
        clearTimeout(timeout)
        abort.signal.removeEventListener("abort", onAbort)
      }
    }
    const requestPermission = async (params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> => {
      if (params.sessionId !== sessionId || replaying || abort.signal.aborted) return { outcome: { outcome: "cancelled" } }
      // Persistent grants are intentionally not offered: one explicit choice, one operation.
      const options = params.options.filter((option) => option.kind === "allow_once" || option.kind === "reject_once")
      if (!options.length) return { outcome: { outcome: "cancelled" } }
      const question = `Allow Qoder: ${params.toolCall.title ?? params.toolCall.toolCallId}?\n\n${JSON.stringify(params.toolCall.rawInput ?? params.toolCall.locations ?? {}, null, 2)}`
      const labels = options.map((option, index) => `${index + 1}. ${option.name}`)
      const tool = normalizeToolCall({ toolName: "AskUserQuestion", toolId: randomUUID(), input: {
        questions: [{ id: "permission", question, options: labels.map((label) => ({ label })), multiSelect: false }],
      } }) as HarnessToolRequest["tool"]
      const result = await ask({ tool })
      const answer = asRecord(asRecord(result)?.answers)?.permission
      const index = Array.isArray(answer) && answer.length === 1 ? labels.indexOf(answer[0]) : -1
      const option = options[index]
      return !abort.signal.aborted && asRecord(result)?.discarded !== true && option
        ? { outcome: { outcome: "selected", optionId: option.optionId } }
        : { outcome: { outcome: "cancelled" } }
    }
    const sessionUpdate = async (params: acp.SessionNotification) => {
      if (replaying || params.sessionId !== sessionId || abort.signal.aborted) return
      const update = params.update
      switch (update.sessionUpdate) {
        case "agent_message_chunk":
          if (update.content.type === "text") {
            text = text ? { ...text, text: text.text + update.content.text }
              : timestamped({ kind: "assistant_text", text: update.content.text }) as Extract<TranscriptEntry, { kind: "assistant_text" }>
            queue.push({ type: "streaming_text", entry: text })
          }
          break
        case "agent_thought_chunk":
          if (update.content.type === "text") emit({ kind: "status", status: update.content.text })
          break
        case "tool_call":
        case "tool_call_update": {
          flushText()
          const previous = tools.get(update.toolCallId)
          const tool = { ...previous, ...update, title: update.title ?? previous?.title ?? "Qoder tool" }
          tools.set(tool.toolCallId, tool)
          if ((tool.status === "completed" || tool.status === "failed") && !completed.has(tool.toolCallId)) {
            emitTool(tool)
            completed.add(tool.toolCallId)
            emit({ kind: "tool_result", toolId: tool.toolCallId, isError: tool.status === "failed", content: tool.rawOutput ?? tool.content ?? "" })
          }
          break
        }
      }
    }
    const client: acp.Client = {
      requestPermission, sessionUpdate,
      unstable_createElicitation: async (params) => {
        try {
          if (params.mode !== "form" || !("sessionId" in params) || params.sessionId !== sessionId || replaying || abort.signal.aborted) return { action: "cancel" }
          const form = qoderForm(params.requestedSchema)
          if (!form) return { action: "cancel" }
          const tool = normalizeToolCall({ toolName: "AskUserQuestion", toolId: randomUUID(), input: { questions: form.questions } }) as HarnessToolRequest["tool"]
          const result = await ask({ tool })
          if (!result || asRecord(result)?.discarded === true || abort.signal.aborted) return { action: "cancel" }
          return { action: "accept", content: form.parse(result) }
        } catch {
          return { action: "cancel" }
        }
      },
    }
    void (async () => {
      try {
        const argv = ["--acp", "--permission-mode", "default"]
        if (args.disablePreconfiguredMcp) argv.push("--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}')
        child = this.spawnAgent({ cwd: args.cwd, argv })
        child.stderr?.resume() // Do not surface native diagnostics that can contain account details.
        child.once("error", () => { finish("Could not start Qoder CLI. Check installation and sign-in."); stop() })
        child.once("close", () => { if (!finished) finish(abort.signal.aborted ? undefined : "Qoder ACP connection closed before the turn completed.", abort.signal.aborted); stop() })
        if (!child.stdin || !child.stdout) throw new Error("Qoder ACP requires stdin and stdout.")
        connection = new acp.ClientSideConnection(() => client, qoderStream(child))
        connection.signal.addEventListener("abort", () => {
          if (!finished) finish("Qoder ACP connection closed before the turn completed.")
          stop()
        }, { once: true })
        const startupTimeout = setTimeout(() => { finish("Qoder ACP session startup timed out."); stop() }, 30_000)
        startupTimeout.unref()
        try {
          const init = await connection.initialize({ protocolVersion: acp.PROTOCOL_VERSION, clientInfo: { name: "kanna", version: APP_VERSION }, clientCapabilities: { elicitation: { form: {} } } })
          canClose = Boolean(init.agentCapabilities?.sessionCapabilities?.close)
          if (init.protocolVersion !== acp.PROTOCOL_VERSION) throw new Error("Unsupported Qoder ACP protocol version.")
          if ((images.length || args.imagePreflight) && !init.agentCapabilities?.promptCapabilities?.image) throw new Error("This Qoder CLI does not support ACP image prompts. Update Qoder or choose another provider.")
          if (args.imagePreflight) { finish(); return }
          if (abort.signal.aborted) return
          let state: acp.NewSessionResponse | acp.LoadSessionResponse
          if (args.sessionToken) {
            if (!init.agentCapabilities?.loadSession && !init.agentCapabilities?.sessionCapabilities?.resume) throw new Error("This Qoder CLI cannot resume ACP sessions. Start a new chat or update Qoder.")
            sessionId = args.sessionToken
            state = init.agentCapabilities?.sessionCapabilities?.resume
              ? await connection.resumeSession({ sessionId, cwd: args.cwd, mcpServers: [] })
              : await connection.loadSession({ sessionId, cwd: args.cwd, mcpServers: [] })
          } else {
            const session = await connection.newSession({ cwd: args.cwd, mcpServers: [] })
            sessionId = session.sessionId
            state = session
          }
          if (abort.signal.aborted) return
          // Use the advertised safe mode, never an inherited auto/bypass selection.
          // ponytail: verified 1.1.103 labels only; add semantic mode metadata when ACP supplies it.
          const safeMode = state.modes?.availableModes.find((mode) => mode.name === "Default" && mode.description === "Prompts for approval")
          if (!safeMode) throw new Error("Qoder ACP does not advertise its safe default mode. Update Qoder.")
          await connection.setSessionMode({ sessionId, modeId: safeMode.id })
          if (state.models) args.onModels?.(state.models)
          if (args.model !== "default") {
            if (!state.models?.availableModels.some((model) => model.modelId === args.model)) throw new Error("Selected Qoder model is unavailable. Choose a model from the live catalog.")
            await connection.unstable_setSessionModel({ sessionId, modelId: args.model })
          }
          queue.push({ type: "session_token", sessionToken: sessionId })
          emit({ kind: "system_init", provider: "qoder", model: args.model === "default" ? state.models?.currentModelId ?? "default" : args.model, tools: [], agents: [], slashCommands: [], mcpServers: [] })
        } finally {
          clearTimeout(startupTimeout)
        }
        if (abort.signal.aborted || !sessionId) return
        replaying = false
        const result = await connection.prompt({ sessionId, prompt: [{ type: "text", text: args.content }, ...images] })
        let closeTimeout: ReturnType<typeof setTimeout> | undefined
        try {
          if (canClose) await Promise.race([
            connection.closeSession({ sessionId }).catch(() => undefined),
            new Promise<void>((resolve) => { closeTimeout = setTimeout(resolve, 1500) }),
          ])
        }
        finally { clearTimeout(closeTimeout) }
        finish(result.stopReason === "end_turn" || result.stopReason === "cancelled" ? undefined : `Qoder stopped: ${result.stopReason}`, result.stopReason === "cancelled")
      } catch (error) {
        const safeMessage = error instanceof Error && safeErrors.has(error.message) ? error.message : "Qoder ACP turn failed. Check CLI sign-in, model availability and session compatibility."
        if (!finished) finish(abort.signal.aborted ? undefined : safeMessage, abort.signal.aborted)
      } finally {
        stop()
        if (!finished) finish(undefined, true)
      }
    })()
    return {
      provider: "qoder", stream: queue,
      interrupt: async () => {
        if (finished) return
        abort.abort()
        if (connection && sessionId) void connection.cancel({ sessionId }).catch(() => undefined)
        let timeout: ReturnType<typeof setTimeout> | undefined
        await Promise.race([finishedPromise, new Promise<void>((resolve) => { timeout = setTimeout(resolve, 1500) })])
        clearTimeout(timeout)
        finish(undefined, true)
        stop()
      },
      close: () => { finish(undefined, true); stop() },
    }
  }
}

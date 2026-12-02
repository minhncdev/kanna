import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { EventEmitter } from "node:events"
import { mkdtemp, mkdir, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { PassThrough, Readable, Writable } from "node:stream"
import * as acp from "@agentclientprotocol/sdk"
import { QoderAcpManager, qoderForm, readQoderImages, type StartQoderTurnArgs } from "./qoder-acp"
import { providerAttachmentError, QODER_MAX_IMAGE_BYTES, QODER_MAX_IMAGE_TOTAL_BYTES, type ChatAttachment } from "../shared/types"
import type { HarnessEvent, HarnessToolRequest, HarnessTurn } from "./harness-types"
import { processTranscriptMessages } from "../client/lib/parseTranscript"

const models: acp.SessionModelState = { currentModelId: "auto", availableModels: [{ modelId: "auto", name: "Auto" }, { modelId: "live-model", name: "Live Model" }] }
const modes: acp.SessionModeState = { currentModeId: "unsafe", availableModes: [
  { id: "safe-native-id", name: "Default", description: "Prompts for approval" },
  { id: "unsafe", name: "Bypass Permissions" },
] }

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=", "base64")
const temporaryProjects: string[] = []
afterEach(async () => { for (const cwd of temporaryProjects.splice(0)) await rm(cwd, { recursive: true, force: true }) })
async function uploadedImage() {
  const cwd = await mkdtemp(path.join(tmpdir(), "kanna-qoder-image-"))
  temporaryProjects.push(cwd)
  await mkdir(path.join(cwd, ".kanna", "uploads"), { recursive: true })
  const absolutePath = path.join(cwd, ".kanna", "uploads", "pixel.png")
  await writeFile(absolutePath, PNG)
  const image: ChatAttachment = { id: "pixel", kind: "image", displayName: "pixel.png", absolutePath, relativePath: "./.kanna/uploads/pixel.png", mimeType: "image/png", size: PNG.length, contentUrl: "/unused" }
  return { cwd, image }
}

class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed: NodeJS.Signals[] = []
  kill(signal: NodeJS.Signals = "SIGTERM") {
    this.killed.push(signal)
    this.stdout.end()
    this.stdin.end()
    this.emit("close", 0)
    return true
  }
}

function harness(options: {
  resume?: boolean
  load?: boolean
  image?: boolean
  modes?: acp.SessionModeState
  prompt?: (client: acp.AgentSideConnection) => Promise<acp.PromptResponse>
  initialize?: () => Promise<acp.InitializeResponse>
  close?: () => Promise<acp.CloseSessionResponse>
  ignoreTerm?: boolean
} = {}) {
  const child = new FakeChild()
  if (options.ignoreTerm) {
    const kill = child.kill.bind(child)
    child.kill = (signal = "SIGTERM") => { if (signal === "SIGTERM") { child.killed.push(signal); return true }; return kill(signal) }
  }
  const calls: Array<[string, unknown]> = []
  let client!: acp.AgentSideConnection
  const state = { models, modes: options.modes ?? modes }
  client = new acp.AgentSideConnection(() => ({
    authenticate: async () => ({}),
    initialize: options.initialize ?? (async (params) => {
      calls.push(["initialize", params])
      return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { promptCapabilities: { image: options.image ?? true }, loadSession: options.load ?? true, sessionCapabilities: options.resume ? { resume: {}, close: {} } : { close: {} } } }
    }),
    newSession: async (params) => { calls.push(["new", params]); return { sessionId: "session-1", ...state } },
    loadSession: async (params) => {
      calls.push(["load", params])
      await client.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OLD HISTORY" } } })
      return state
    },
    resumeSession: async (params) => { calls.push(["resume", params]); return state },
    setSessionMode: async (params) => { calls.push(["mode", params]); return {} },
    unstable_setSessionModel: async (params) => { calls.push(["model", params]); return {} },
    prompt: async (params) => {
      calls.push(["prompt", params])
      return options.prompt ? options.prompt(client) : { stopReason: "end_turn" }
    },
    cancel: async (params) => { calls.push(["cancel", params]) },
    closeSession: async (params) => { calls.push(["close", params]); return options.close ? options.close() : {} },
  }), acp.ndJsonStream(Writable.toWeb(child.stdout) as WritableStream<Uint8Array>, Readable.toWeb(child.stdin) as unknown as ReadableStream<Uint8Array>))
  const manager = new QoderAcpManager((params) => { calls.push(["spawn", params]); return child })
  const start = (args: Partial<StartQoderTurnArgs> = {}) => manager.startTurn({ cwd: "/empty", content: "tiny", model: "default", sessionToken: null, ...args })
  return { start, child, calls, client, manager }
}

async function collect(turn: HarnessTurn) {
  return Array.fromAsync(turn.stream)
}

function entries(events: HarnessEvent[]) { return events.flatMap((event) => event.type === "transcript" && event.entry ? [event.entry] : []) }
async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(5)
  expect(condition()).toBe(true)
}

const permission = {
  sessionId: "session-1", toolCall: { toolCallId: "native-tool", title: "Run Bash", rawInput: { command: "echo tiny" } },
  options: [
    { optionId: "allow-native", kind: "allow_once", name: "Allow once" },
    { optionId: "always-native", kind: "allow_always", name: "Always allow" },
    { optionId: "deny-native", kind: "reject_once", name: "Reject" },
  ],
} satisfies acp.RequestPermissionRequest

describe("Qoder ACP", () => {
  test("real bytes at 20 MiB and just below pass; one byte over rejects before spawn", async () => {
    const { cwd, image } = await uploadedImage()
    const bytes = Buffer.alloc(QODER_MAX_IMAGE_BYTES)
    PNG.copy(bytes)
    await writeFile(image.absolutePath, bytes)
    const four = Array.from({ length: 4 }, (_, index) => ({ ...image, id: String(index), size: bytes.length }))
    const blocks = await readQoderImages(cwd, four)
    expect(blocks).toHaveLength(4)
    expect(blocks.reduce((sum, block) => sum + (block.type === "image" ? Buffer.from(block.data, "base64").length : 0), 0)).toBe(QODER_MAX_IMAGE_TOTAL_BYTES)
    await truncate(image.absolutePath, bytes.length - 1)
    expect(await readQoderImages(cwd, four.map((attachment) => ({ ...attachment, size: bytes.length - 1 })))).toHaveLength(4)
    const h = harness()
    await expect(h.start({ cwd, attachments: [...four, { ...image, size: 1 }] })).rejects.toThrow("20 MiB")
    expect(h.calls).toEqual([])
  })

  test("animated GIF copies original bytes unchanged without claiming frame interpretation", async () => {
    const { cwd, image } = await uploadedImage()
    const gif = Buffer.from("47494638396101000100800000ff00000000ff21ff0b4e45545343415045322e30030100000021f904000a0000002c000000000100010000020244010021f904000a0000002c00000000010001000002024c01003b", "hex")
    await writeFile(image.absolutePath, gif)
    const [block] = await readQoderImages(cwd, [{ ...image, mimeType: "image/gif", size: gif.length }])
    expect(block).toEqual({ type: "image", mimeType: "image/gif", data: gif.toString("base64") })
  })

  test("reject-once permission returns native denial, never persistent grant", async () => {
    let outcome: acp.RequestPermissionResponse | undefined
    const h = harness({ prompt: async (client) => { outcome = await client.requestPermission(permission); return { stopReason: "end_turn" } } })
    await collect(await h.start({ onToolRequest: async () => ({ answers: { permission: ["2. Reject"] } }) }))
    expect(outcome).toEqual({ outcome: { outcome: "selected", optionId: "deny-native" } })
  })

  test("Stop bounds cancellation even when native stdin never drains", async () => {
    const h = harness({ prompt: () => new Promise(() => {}) })
    const turn = await h.start()
    const stream = collect(turn)
    await waitFor(() => h.calls.some(([name]) => name === "prompt"))
    h.child.stdin.write = (() => true) as typeof h.child.stdin.write
    const started = Date.now()
    await turn.interrupt()
    expect(Date.now() - started).toBeLessThan(2500)
    expect(entries(await stream).at(-1)).toMatchObject({ kind: "result", subtype: "cancelled" })
    expect(h.child.killed).toContain("SIGTERM")
  })

  test("image preflight fails before draft acknowledgement; supported probe never creates a session", async () => {
    for (const image of [true, false]) {
      const h = harness({ image })
      if (image) await h.manager.checkImageSupport("/empty")
      else await expect(h.manager.checkImageSupport("/empty")).rejects.toThrow("does not support ACP image")
      expect(h.calls.map(([name]) => name)).toEqual(["spawn", "initialize"])
      expect(h.child.killed).toContain("SIGTERM")
      // A command's repeated file validations share one handshake, not one per image.
      if (image) await h.manager.checkImageSupport("/empty")
      expect(h.calls.filter(([name]) => name === "spawn")).toHaveLength(1)
    }
  })

  test("native prompt includes exact image bytes and MIME on new, resume and load turns", async () => {
    const { cwd, image } = await uploadedImage()
    for (const state of [{}, { sessionToken: "session-1", resume: true }, { sessionToken: "session-1", resume: false }]) {
      const h = harness({ resume: state.resume })
      const events = await collect(await h.start({ cwd, content: "Look", attachments: [image, { ...image, id: "second" }, { ...image, id: "file", kind: "file", displayName: "notes.txt", mimeType: "text/plain", absolutePath: "/not-read" }], sessionToken: state.sessionToken ?? null }))
      expect(h.calls.find(([name]) => name === "prompt")?.[1]).toEqual({ sessionId: "session-1", prompt: [
        { type: "text", text: "Look" }, { type: "image", mimeType: "image/png", data: PNG.toString("base64") }, { type: "image", mimeType: "image/png", data: PNG.toString("base64") },
      ] })
      expect(entries(events).at(-1)).toMatchObject({ kind: "result", isError: false })
      expect(JSON.stringify(events)).not.toContain(PNG.toString("base64"))
    }
  })

  test("unsupported or missing image capability fails before native session creation or prompt", async () => {
    const { cwd, image } = await uploadedImage()
    for (const h of [harness({ image: false }), harness({ initialize: async () => ({ protocolVersion: acp.PROTOCOL_VERSION }) })]) {
      const events = await collect(await h.start({ cwd, attachments: [image] }))
      expect(entries(events).at(-1)).toMatchObject({ kind: "result", isError: true, result: expect.stringContaining("does not support ACP image") })
      expect(h.calls.some(([name]) => name === "new" || name === "prompt")).toBe(false)
    }
    expect(entries(await collect(await harness({ image: false }).start())).at(-1)).toMatchObject({ isError: false })
  })

  test("image metadata limits do not restrict other providers or ordinary file references", () => {
    const image: ChatAttachment = { id: "i", kind: "image", displayName: "i.png", mimeType: "image/png", size: 1, absolutePath: "/unused", relativePath: "unused", contentUrl: "/unused" }
    for (const mimeType of ["image/png", "image/jpeg", "image/gif", "image/webp"]) expect(providerAttachmentError("qoder", [{ ...image, mimeType }])).toBeNull()
    for (const size of [0, -1, NaN, Infinity, 1.5, QODER_MAX_IMAGE_BYTES + 1]) expect(providerAttachmentError("qoder", [{ ...image, size }])).toContain("5 MiB")
    expect(providerAttachmentError("qoder", Array.from({ length: 5 }, () => ({ ...image, size: QODER_MAX_IMAGE_BYTES })))).toContain("20 MiB")
    expect(providerAttachmentError("qoder", Array.from({ length: 4 }, () => ({ ...image, size: QODER_MAX_IMAGE_BYTES })))).toBeNull()
    expect(providerAttachmentError("qoder", [{ ...image, mimeType: "image/svg+xml" }])).toContain("PNG, JPEG, GIF or WebP")
    for (const provider of ["claude", "codex", "cursor", "grok", "pi"] as const) expect(providerAttachmentError(provider, [{ ...image, size: Infinity }])).toBeNull()
    expect(providerAttachmentError("qoder", [{ ...image, kind: "file", displayName: "notes.txt", mimeType: "text/plain", size: Infinity }])).toBeNull()
  })

  test("read, byte-size, signature and path failures reject before spawn without exposing file data", async () => {
    const { cwd, image } = await uploadedImage()
    const outside = path.join(cwd, "outside.png")
    await writeFile(outside, PNG)
    const link = path.join(cwd, ".kanna", "uploads", "link.png")
    await symlink(outside, link)
    for (const invalid of [
      { ...image, absolutePath: outside, relativePath: "outside.png" },
      { ...image, absolutePath: link, relativePath: "./.kanna/uploads/link.png" },
      { ...image, relativePath: "../pixel.png" },
      { ...image, absolutePath: image.absolutePath + ".missing", relativePath: image.relativePath + ".missing" },
      { ...image, size: image.size - 1 },
      { ...image, size: QODER_MAX_IMAGE_BYTES + 1 },
      { ...image, mimeType: "image/jpeg" },
    ]) {
      const h = harness()
      await expect(h.start({ cwd, attachments: [invalid] })).rejects.toThrow(/Qoder image/)
      expect(h.calls).toEqual([])
    }
    await truncate(image.absolutePath, QODER_MAX_IMAGE_BYTES + 1)
    await expect(readQoderImages(cwd, [image])).rejects.toThrow("could not be read or validated")
    await writeFile(image.absolutePath, Buffer.alloc(PNG.length, 65))
    await expect(readQoderImages(cwd, [image])).rejects.toThrow("could not be read or validated")
    await rm(image.absolutePath)
    await mkdir(image.absolutePath)
    await expect(readQoderImages(cwd, [image])).rejects.toThrow("could not be read or validated")
    await rm(path.join(cwd, ".kanna", "uploads"), { recursive: true })
    await symlink(cwd, path.join(cwd, ".kanna", "uploads"))
    await expect(readQoderImages(cwd, [{ ...image, absolutePath: path.join(cwd, ".kanna", "uploads", "outside.png"), relativePath: "./.kanna/uploads/outside.png" }])).rejects.toThrow("could not be read or validated")
  })

  test("text reaches live hydration before prompt completes, then persists once with the same id", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const h = harness({ prompt: async (client) => {
      for (const text of ["Hello **", "world**"]) await client.sessionUpdate({ sessionId: "session-1", update: {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text },
      } })
      await held
      return { stopReason: "end_turn" }
    } })
    const events: HarnessEvent[] = []
    const reading = (async () => { for await (const event of (await h.start()).stream) events.push(event) })()
    try {
      await waitFor(() => events.filter((event) => event.type === "streaming_text").length === 2)
      const live = events.filter((event) => event.type === "streaming_text").map((event) => event.entry!)
      expect(live[0]).toMatchObject({ kind: "assistant_text", text: "Hello **" })
      expect(live[1]).toMatchObject({ _id: live[0]._id, kind: "assistant_text", text: "Hello **world**" })
      expect(entries(events).some((entry) => entry.kind === "assistant_text" || entry.kind === "result")).toBe(false)
      if (live[0].kind !== "assistant_text" || live[1].kind !== "assistant_text") throw new Error("Expected live text")
      const first = processTranscriptMessages(entries(events), null, live[0])
      const second = processTranscriptMessages(entries(events), first, live[1])
      expect(first.filter((row) => row.kind === "assistant_text")).toMatchObject([{ text: "Hello **" }])
      expect(second.filter((row) => row.kind === "assistant_text")).toMatchObject([{ text: "Hello **world**" }])
    } finally { release() }
    await reading
    const transcript = entries(events)
    const text = transcript.filter((entry) => entry.kind === "assistant_text")
    expect(text).toHaveLength(1)
    expect(text[0]._id).toBe(events.find((event) => event.type === "streaming_text")!.entry!._id)
    expect(processTranscriptMessages(JSON.parse(JSON.stringify(transcript))).filter((row) => row.kind === "assistant_text"))
      .toMatchObject([{ text: "Hello **world**" }])
  })

  test("chunked markdown hydrates as one assistant row; partial tools hydrate once with replacement content", async () => {
    const h = harness({ prompt: async (client) => {
      for (const update of [
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello **" } },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world**" } },
        { sessionUpdate: "tool_call", toolCallId: "t1", title: "Bash", kind: "execute", status: "pending", rawInput: { command: "echo old" } },
        { sessionUpdate: "tool_call_update", toolCallId: "t1", rawInput: { command: "echo final" }, content: [{ type: "content", content: { type: "text", text: "old content" } }] },
        { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "final content" } }] },
      ] satisfies acp.SessionUpdate[]) await client.sessionUpdate({ sessionId: "session-1", update })
      return { stopReason: "end_turn" }
    } })
    const transcript = entries(await collect(await h.start()))
    const hydrated = processTranscriptMessages(transcript)
    expect(hydrated.filter((row) => row.kind === "assistant_text")).toMatchObject([{ text: "Hello **world**" }])
    const calls = hydrated.filter((row) => row.kind === "tool")
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ toolId: "t1", input: { command: "echo final" }, isError: false })
    expect(JSON.stringify(calls[0])).toContain("final content")
    expect(JSON.stringify(calls[0])).not.toContain("old content")
    expect(processTranscriptMessages(JSON.parse(JSON.stringify(transcript)))).toEqual(hydrated)
  })

  test("malformed or invalid native output fails privately without logging synthetic secrets", async () => {
    const logs = spyOn(console, "error").mockImplementation(() => {})
    try {
      for (const output of ["Authorization: Bearer SYNTHETIC_TOKEN_DO_NOT_USE\n", '{"jsonrpc":"2.0","method":"session/update","params":{"token":"SYNTHETIC_TOKEN_DO_NOT_USE"}}\n']) {
        const h = harness({ initialize: () => new Promise(() => {}) })
        const stream = collect(await h.start())
        h.child.stdout.write(output)
        const result = entries(await stream).at(-1)
        expect(result).toMatchObject({ kind: "result", isError: true })
        expect(JSON.stringify(result)).not.toContain("SYNTHETIC_TOKEN_DO_NOT_USE")
      }
      expect(logs).not.toHaveBeenCalled()
    } finally { logs.mockRestore() }
  })

  test("native errors cannot impersonate trusted error prefixes", async () => {
    const h = harness({ initialize: () => new Promise(() => {}) })
    h.child.stdin.on("data", (chunk) => {
      const request = JSON.parse(chunk.toString())
      if (request.method === "initialize") h.child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "This Qoder SYNTHETIC_PRIVATE_DIAGNOSTIC" } }) + "\n")
    })
    const result = entries(await collect(await h.start())).at(-1)
    expect(result).toMatchObject({ kind: "result", isError: true })
    expect(JSON.stringify(result)).not.toContain("SYNTHETIC_PRIVATE_DIAGNOSTIC")
  })

  test("permission timeout fails closed and aborts pending UI", async () => {
    const nativeSetTimeout = globalThis.setTimeout
    let expire: (() => void) | undefined
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms: number, ...args: unknown[]) => {
      if (ms === 300_000) expire = callback
      return nativeSetTimeout(callback, ms, ...args)
    }) as typeof setTimeout)
    let asked = false
    let uiSignal: AbortSignal | undefined
    const h = harness({ prompt: async (client) => { await client.requestPermission(permission); return { stopReason: "end_turn" } } })
    const turn = await h.start({ onToolRequest: async (_request, signal) => { asked = true; uiSignal = signal; return new Promise(() => {}) } })
    const stream = collect(turn)
    try {
      await waitFor(() => asked)
      expect(expire).toBeDefined()
      expire!()
      expect(entries(await stream).at(-1)).toMatchObject({ kind: "result", isError: true, result: "Qoder approval timed out." })
      expect(uiSignal?.aborted).toBe(true)
      expect(h.child.killed).toContain("SIGTERM")
    } finally { turn.close(); timer.mockRestore() }
  })

  test("stdout disconnect during pending permission cancels UI and kills child", async () => {
    let asked = false
    const h = harness({ prompt: async (client) => {
      await client.requestPermission(permission)
      return { stopReason: "end_turn" }
    } })
    const turn = await h.start({ onToolRequest: async () => { asked = true; return new Promise(() => {}) } })
    const stream = collect(turn)
    try {
      await waitFor(() => asked)
      h.child.stdout.end()
      await waitFor(() => h.child.killed.length > 0)
      expect(entries(await stream).at(-1)).toMatchObject({ kind: "result", isError: true })
    } finally { turn.close() }
  })

  test("hung session close settles turn and escalates when process ignores TERM", async () => {
    const h = harness({ close: () => new Promise(() => {}), ignoreTerm: true })
    const result = entries(await collect(await h.start())).at(-1)
    expect(result).toMatchObject({ kind: "result", subtype: "success" })
    expect(h.child.killed).toEqual(["SIGTERM"])
    await Bun.sleep(1550)
    expect(h.child.killed).toEqual(["SIGTERM", "SIGKILL"])
  })

  test.skipIf(process.platform === "win32")("parent close still escalates its owned process group and kills TERM-resistant descendant", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "kanna-qoder-process-group-"))
    temporaryProjects.push(cwd)
    const parentFile = path.join(cwd, "parent.pid"), descendantFile = path.join(cwd, "descendant.pid")
    const descendant = path.join(cwd, "descendant.js"), fixture = path.join(cwd, "fixture.js")
    await writeFile(descendant, `import {writeFileSync} from 'node:fs';process.on('SIGTERM',()=>{});writeFileSync(${JSON.stringify(descendantFile)},String(process.pid));setInterval(()=>{},1000)`)
    await writeFile(fixture, `import {spawn} from 'node:child_process';import {existsSync,writeFileSync} from 'node:fs';import {createInterface} from 'node:readline';writeFileSync(${JSON.stringify(parentFile)},String(process.pid));spawn(process.execPath,[${JSON.stringify(descendant)}],{stdio:'ignore'});while(!existsSync(${JSON.stringify(descendantFile)}))await Bun.sleep(5);for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.method==='initialize')console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}}))}`)
    await writeFile(path.join(cwd, "qoder"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)}\n`, { mode: 0o755 })
    const oldPath = process.env.PATH
    let parentPid: number | undefined, descendantPid: number | undefined
    let turn: HarnessTurn | undefined
    const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
    try {
      process.env.PATH = cwd + path.delimiter + (oldPath ?? "")
      turn = await new QoderAcpManager().startTurn({ cwd, content: "", model: "default", sessionToken: null, imagePreflight: true })
      if (oldPath === undefined) delete process.env.PATH
      else process.env.PATH = oldPath
      expect(entries(await collect(turn)).at(-1)).toMatchObject({ kind: "result", isError: false })
      parentPid = Number(await readFile(parentFile, "utf8"))
      descendantPid = Number(await readFile(descendantFile, "utf8"))
      expect(parentPid).toBeGreaterThan(1)
      expect(descendantPid).toBeGreaterThan(1)
      for (let i = 0; i < 300 && (alive(parentPid) || alive(descendantPid)); i++) await Bun.sleep(10)
      expect(alive(parentPid)).toBe(false)
      expect(alive(descendantPid)).toBe(false)
    } finally {
      if (oldPath === undefined) delete process.env.PATH
      else process.env.PATH = oldPath
      turn?.close()
      if (!parentPid) {
        try { parentPid = Number(await readFile(parentFile, "utf8")) } catch { /* Fixture never spawned. */ }
      }
      if (parentPid) { try { process.kill(-parentPid, "SIGKILL") } catch { /* Owned group already gone. */ } }
    }
  }, 10_000)

  test("native lifecycle streams text/thought/tools; safe advertised mode precedes prompt", async () => {
    let liveModels: acp.SessionModelState | undefined
    const h = harness({ prompt: async (client) => {
      for (const update of [
        { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking" } },
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } },
        { sessionUpdate: "tool_call", toolCallId: "t1", title: "Bash", kind: "execute", status: "pending", rawInput: { command: "echo tiny" } },
        { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: "tiny" },
        { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
      ] satisfies acp.SessionUpdate[]) await client.sessionUpdate({ sessionId: "session-1", update })
      return { stopReason: "end_turn" }
    } })
    const events = await collect(await h.start({ model: "live-model", disablePreconfiguredMcp: true, onModels: (value) => { liveModels = value } }))
    expect(events[0]).toEqual({ type: "session_token", sessionToken: "session-1" })
    expect(entries(events).map((entry) => entry.kind)).toEqual(["system_init", "status", "assistant_text", "tool_call", "tool_result", "result"])
    expect(entries(events).find((entry) => entry.kind === "tool_call")).toMatchObject({ tool: { toolKind: "bash", input: { command: "echo tiny" } } })
    expect(liveModels).toEqual(models)
    expect(h.calls.map(([name]) => name)).toEqual(["spawn", "initialize", "new", "mode", "model", "prompt", "close"])
    expect(h.calls.find(([name]) => name === "mode")?.[1]).toEqual({ sessionId: "session-1", modeId: "safe-native-id" })
    expect(h.calls[0][1]).toMatchObject({ argv: ["--acp", "--permission-mode", "default", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'] })
    expect(h.child.killed).toEqual(["SIGTERM"])
  })

  test("resume preferred; load fallback suppresses replay; neither creates replacement session", async () => {
    for (const resume of [true, false]) {
      const h = harness({ resume })
      const events = await collect(await h.start({ sessionToken: "session-1" }))
      expect(h.calls.some(([name]) => name === (resume ? "resume" : "load"))).toBe(true)
      expect(h.calls.some(([name]) => name === "new")).toBe(false)
      expect(JSON.stringify(events)).not.toContain("OLD HISTORY")
    }
  })

  test("unsupported resume, missing safe mode, unavailable model all fail before prompt", async () => {
    for (const args of [
      { options: { load: false }, start: { sessionToken: "old" } },
      { options: { modes: { currentModeId: "unsafe", availableModes: [{ id: "unsafe", name: "Bypass Permissions" }] } }, start: {} },
      { options: {}, start: { model: "invented" } },
    ]) {
      const h = harness(args.options)
      const result = entries(await collect(await h.start(args.start))).at(-1)
      expect(result).toMatchObject({ kind: "result", isError: true })
      expect(h.calls.some(([name]) => name === "prompt")).toBe(false)
    }
  })

  test("permission waits for UI; validates choice and returns exact one-time optionId", async () => {
    let request!: HarnessToolRequest
    let answer!: (value: unknown) => void
    let outcome: acp.RequestPermissionResponse | undefined
    const h = harness({ prompt: async (client) => {
      outcome = await client.requestPermission(permission)
      return { stopReason: "end_turn" }
    } })
    const stream = collect(await h.start({ onToolRequest: (value) => { request = value; return new Promise((resolve) => { answer = resolve }) } }))
    await waitFor(() => Boolean(request))
    expect(outcome).toBeUndefined()
    expect(request.tool.input).toMatchObject({ questions: [{ id: "permission", options: [{ label: "1. Allow once" }, { label: "2. Reject" }] }] })
    expect(JSON.stringify(request.tool.input)).toContain("echo tiny")
    answer({ answers: { permission: ["1. Allow once"] } })
    await stream
    expect(outcome).toEqual({ outcome: { outcome: "selected", optionId: "allow-native" } })
  })

  test("absent UI denies permissions rather than granting first choice", async () => {
    let outcome: acp.RequestPermissionResponse | undefined
    const h = harness({ prompt: async (client) => { outcome = await client.requestPermission(permission); return { stopReason: "end_turn" } } })
    await collect(await h.start())
    expect(outcome).toEqual({ outcome: { outcome: "cancelled" } })
  })

  test("custom answers and UI failures cancel permission without broadening grants", async () => {
    for (const reply of [null, { answers: { permission: ["Always allow"] } }, { discarded: true, answers: { permission: ["1. Allow once"] } }, new Error("private UI diagnostic")]) {
      let outcome: acp.RequestPermissionResponse | undefined
      const h = harness({ prompt: async (client) => { outcome = await client.requestPermission(permission); return { stopReason: "end_turn" } } })
      await collect(await h.start({ onToolRequest: async () => { if (reply instanceof Error) throw reply; return reply } }))
      expect(outcome).toEqual({ outcome: { outcome: "cancelled" } })
    }
  })

  test("cancel pending approval emits ACP notification, settles stream and kills process", async () => {
    let asked = false
    const h = harness({ prompt: async (client) => { await client.requestPermission(permission); return { stopReason: "cancelled" } } })
    const turn = await h.start({ onToolRequest: async () => { asked = true; return new Promise(() => {}) } })
    const stream = collect(turn)
    await waitFor(() => asked)
    await turn.interrupt()
    expect(entries(await stream).at(-1)).toMatchObject({ kind: "result", subtype: "cancelled", isError: false })
    expect(h.child.killed.length).toBe(1)
    // SDK's cancel is a notification, not an outstanding RPC.
    await waitFor(() => h.calls.some(([name]) => name === "cancel"))
  })

  test("native process exit and startup cancellation do not hang", async () => {
    const h = harness({ initialize: () => new Promise(() => {}) })
    const turn = await h.start()
    const stream = collect(turn)
    turn.close()
    expect(entries(await stream).at(-1)).toMatchObject({ kind: "result", subtype: "cancelled" })
    const crashed = harness({ initialize: () => new Promise(() => {}) })
    const failed = collect(await crashed.start())
    crashed.child.emit("close", 1)
    expect(entries(await failed).at(-1)).toMatchObject({ kind: "result", isError: true })
    crashed.child.kill()
  })

  test("AskUserQuestion elicitation uses existing UI and replies with native form values", async () => {
    let result: acp.CreateElicitationResponse | undefined
    const h = harness({ prompt: async (client) => {
      result = await client.unstable_createElicitation({ mode: "form", sessionId: "session-1", message: "Choose", requestedSchema: {
        type: "object", properties: { style: { type: "string", enum: ["Quiet", "Bold"] } }, required: ["style"],
      } })
      return { stopReason: "end_turn" }
    } })
    await collect(await h.start({ onToolRequest: async (request) => {
      return { answers: { style: ["Bold"] } }
    } }))
    expect(result).toEqual({ action: "accept", content: { style: "Bold" } })
  })

  test("invalid elicitation answers cancel rather than leaving optimistic UI waiting", async () => {
    let result: acp.CreateElicitationResponse | undefined
    const h = harness({ prompt: async (client) => {
      result = await client.unstable_createElicitation({ mode: "form", sessionId: "session-1", message: "Choose", requestedSchema: {
        type: "object", properties: { style: { type: "string", enum: ["Quiet", "Bold"] } }, required: ["style"],
      } })
      return { stopReason: "end_turn" }
    } })
    await collect(await h.start({ onToolRequest: async () => ({ answers: { style: ["invalid"] } }) }))
    expect(result).toEqual({ action: "cancel" })
  })
})

describe("Qoder form validation", () => {
  test("validates arrays, booleans, numbers and string bounds", () => {
    const form = qoderForm({ type: "object", required: ["tags", "ok", "count", "note"], properties: {
      tags: { type: "array", items: { type: "string", enum: ["A", "B"] }, minItems: 1, maxItems: 2 },
      ok: { type: "boolean" }, count: { type: "integer", minimum: 1, maximum: 3 }, note: { type: "string", minLength: 2 },
    } })!
    expect(form.parse({ answers: { tags: ["A", "B"], ok: ["false"], count: ["2"], note: ["ok"] } })).toEqual({ tags: ["A", "B"], ok: false, count: 2, note: "ok" })
    for (const count of ["", "2.1", "4", "NaN"]) expect(() => form.parse({ answers: { tags: ["A"], ok: ["true"], count: [count], note: ["ok"] } })).toThrow()
    expect(() => form.parse({ answers: { tags: ["C"], ok: ["yes"], count: ["1"], note: ["x"] } })).toThrow()
  })
  test("empty forms and unrepresentable multi-selects are not advertised as answerable", () => {
    expect(qoderForm({})).toBeNull()
    expect(qoderForm({ properties: { tags: { type: "array", items: { type: "string", enum: ["A, B"] } } } })).toBeNull()
  })
})

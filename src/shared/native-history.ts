import type { TranscriptEntry } from "./types"

export type NativeHistoryProvider = "codex" | "claude" | "qoder"

export interface NativeHistorySummary {
  id: string
  provider: NativeHistoryProvider
  sessionId: string
  storeScope: string
  cwd: string
  title: string
  createdAt: number
  updatedAt: number
  model?: string
  modelProvider?: string
  resume: "confirmation-required" | "read-only"
  reason: string
}

export interface NativeConversationPage {
  entries: TranscriptEntry[]
  cursor: string | null
  direction: "older" | "newer"
  warnings: string[]
  model?: string
  modelProvider?: string
  readOnlyReason?: string
}

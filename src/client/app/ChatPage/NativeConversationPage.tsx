import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { NativeConversationPage, NativeHistorySummary } from "../../../shared/native-history"
import type { TranscriptEntry } from "../../../shared/types"
import type { KannaSocket } from "../socket"
import { Button } from "../../components/ui/button"
import { NativeProviderBadge } from "../../components/chat-ui/sidebar/NativeProviderBadge"
import { TranscriptRenderOptionsProvider } from "../../components/messages/render-context"
import { processTranscriptMessages } from "../../lib/parseTranscript"
import { buildResolvedTranscriptRows, KannaTranscriptRow } from "../KannaTranscript"

const noop = () => {}

export function NativeConversationPage({ native, projectId, socket, adoptedChatId }: {
  native: NativeHistorySummary; projectId: string; socket: KannaSocket; adoptedChatId?: string
}) {
  const navigate = useNavigate()
  const [entries, setEntries] = useState<TranscriptEntry[]>([])
  const [page, setPage] = useState<NativeConversationPage | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const read = useCallback(async (cursor?: string) => {
    setBusy(true); setError("")
    try {
      const next = await socket.command<NativeConversationPage>({ type: "nativeHistory.read", projectId, nativeId: native.id, ...(cursor !== undefined ? { cursor } : {}) })
      setPage(next)
      setEntries((held) => {
        const combined = cursor === undefined ? next.entries : next.direction === "older" ? [...next.entries, ...held] : [...held, ...next.entries]
        return [...new Map(combined.map((entry) => [entry._id, entry])).values()]
      })
    } catch (error) { setError(error instanceof Error ? error.message : "Native history could not be read.") }
    finally { setBusy(false) }
  }, [socket, projectId, native.id])
  useEffect(() => { void read() }, [read])
  const rows = useMemo(() => buildResolvedTranscriptRows(processTranscriptMessages(entries), { isLoading: false, localPath: native.cwd, latestToolIds: {} }), [entries, native.cwd])
  const refresh = async () => {
    setBusy(true); setError("")
    try { await socket.command({ type: "project.nativeHistory.refresh", projectId }); await read() }
    catch (error) { setError(error instanceof Error ? error.message : "Native refresh failed."); setBusy(false) }
  }
  const resume = async () => {
    setBusy(true); setError("")
    try {
      const result = await socket.command<{ chatId: string }>({ type: "nativeHistory.adopt", projectId, nativeId: native.id, confirmStopped: confirmed })
      navigate(`/chat/${result.chatId}`)
    } catch (error) { setError(error instanceof Error ? error.message : "Native resume failed. No empty session was created.") }
    finally { setBusy(false) }
  }
  return <section className="flex h-full min-h-0 min-w-0 flex-col bg-background" aria-label="Native conversation">
    <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 max-md:pl-14">
      <NativeProviderBadge provider={native.provider} />
      <h1 className="min-w-0 flex-1 break-words text-sm font-medium">{native.title}</h1>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void refresh()} className="focus-visible:underline">Refresh</Button>
      {adoptedChatId ? <Button variant="outline" size="sm" onClick={() => navigate(`/chat/${adoptedChatId}`)}>Back to chat</Button> : null}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
      <div className="mx-auto max-w-3xl space-y-5 break-words [overflow-wrap:anywhere]">
        <p className="text-xs text-muted-foreground">Native history preview. Provider files remain unchanged. {page?.model || native.model || "Native model not recorded"}{(page?.modelProvider || native.modelProvider) ? ` · ${page?.modelProvider || native.modelProvider}` : ""}</p>
        <p className="text-sm text-muted-foreground">{page?.readOnlyReason || native.reason}</p>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {page?.warnings.map((warning) => <p key={warning} className="text-xs text-muted-foreground">{warning}</p>)}
        {page?.cursor && page.direction === "older" ? <Button variant="outline" disabled={busy} onClick={() => void read(page.cursor!)}>Load older native messages</Button> : null}
        <TranscriptRenderOptionsProvider value={{ readonly: true, localLinkMode: "text" }}>
          {rows.map((row) => <KannaTranscriptRow key={row.id} row={row} toolGroupExpanded={expanded[row.id]} onToolGroupExpandedChange={(id, value) => setExpanded((held) => ({ ...held, [id]: value }))} onAskUserQuestionSubmit={noop} onExitPlanModeConfirm={noop} />)}
        </TranscriptRenderOptionsProvider>
        {busy ? <p role="status" className="text-sm text-muted-foreground">Loading native history…</p> : null}
        {!busy && page && !entries.length ? <p className="text-sm text-muted-foreground">No recoverable messages in this page.</p> : null}
        {page?.cursor && page.direction === "newer" ? <Button variant="outline" disabled={busy} onClick={() => void read(page.cursor!)}>Load more native messages</Button> : null}
      </div>
    </div>
    {!adoptedChatId ? <footer className="space-y-3 border-t px-4 py-3">
      {native.resume === "read-only" || page?.readOnlyReason ? <p className="text-sm">Read-only native history. Resume unavailable.</p> : <>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1 size-4 shrink-0" />I stopped this session in its native app. External activity cannot be detected reliably.</label>
        <Button variant="outline" disabled={busy || !confirmed || !page || Boolean(error)} onClick={() => void resume()} className="focus-visible:underline">Resume same native session</Button>
      </>}
    </footer> : null}
  </section>
}

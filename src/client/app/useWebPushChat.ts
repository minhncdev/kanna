import { useEffect, useRef } from "react"
import { useSidebarStore } from "../stores/sidebarStore"
import { getPushState, isWebPushEnabled, readPushCompletion, restoreWebPush, supportsWebPush, syncPushState } from "../lib/webPush"

export function canReadPushCompletion(doc: Pick<Document, "visibilityState" | "hasFocus">, ready: boolean, viewport: Pick<HTMLElement, "clientHeight" | "scrollHeight" | "scrollTop"> | null) {
  return ready && doc.visibilityState === "visible" && doc.hasFocus() && Boolean(viewport && viewport.clientHeight > 0
    && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 8)
}

export function useWebPushChat(chatId: string | null, ready: boolean) {
  const current = useRef({ chatId, ready })
  current.current = { chatId, ready }
  useEffect(() => {
    if (!supportsWebPush()) return
    let disposed = false
    let busy = false
    let timer: number | undefined
    const refresh = async () => {
      if (disposed || busy || !isWebPushEnabled() || document.visibilityState !== "visible") return
      busy = true
      try {
        let state = await getPushState()
        if (disposed) return
        const view = current.current
        const viewport = document.querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')
        const pending = state.pending.find((item) => item.chatId === view.chatId)
        const row = useSidebarStore.getState().data.projectGroups.flatMap((group) => group.chats).find((item) => item.chatId === view.chatId)
        if (pending && row?.lastTurnEndedAt === pending.endedAt && canReadPushCompletion(document, view.ready, viewport)) {
          state = await readPushCompletion(pending.chatId, pending.completionId)
        }
        if (!disposed) await syncPushState(state)
      } catch { /* Offline/auth expiry: keep unread and retry after reconnect. */ }
      finally { busy = false }
    }
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), 150)
    }
    const restore = () => { void restoreWebPush().then(schedule).catch(() => {}) }
    const message = (event: MessageEvent) => { if (event.data?.type === "kanna-push-refresh") schedule() }
    const unsubscribe = useSidebarStore.subscribe(schedule)
    document.addEventListener("visibilitychange", schedule)
    document.addEventListener("scroll", schedule, true)
    window.addEventListener("focus", schedule)
    window.addEventListener("online", restore)
    window.addEventListener("kanna-push-change", schedule)
    navigator.serviceWorker.addEventListener("message", message)
    const interval = window.setInterval(schedule, 15_000)
    restore()
    return () => {
      disposed = true
      unsubscribe()
      window.clearTimeout(timer)
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", schedule)
      document.removeEventListener("scroll", schedule, true)
      window.removeEventListener("focus", schedule)
      window.removeEventListener("online", restore)
      window.removeEventListener("kanna-push-change", schedule)
      navigator.serviceWorker.removeEventListener("message", message)
    }
  }, [])
  useEffect(() => { window.dispatchEvent(new Event("kanna-push-change")) }, [chatId, ready])
}

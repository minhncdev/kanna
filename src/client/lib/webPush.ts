export interface PushState {
  revision: number
  count: number
  pending: { chatId: string; completionId: string; endedAt: number }[]
}

const ENABLED = "kanna.webPush.enabled"
let enabled = false
try { enabled = localStorage.getItem(ENABLED) === "true" } catch { /* Storage may be blocked. */ }
export const isWebPushEnabled = () => enabled

export function supportsWebPush() {
  return typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator
    && "PushManager" in window && "Notification" in window
}

function setEnabled(value: boolean) {
  enabled = value
  try { localStorage.setItem(ENABLED, String(value)) } catch { /* Current session still works. */ }
  window.dispatchEvent(new Event("kanna-push-change"))
}

async function request<T>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/web-push/${route}`, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: body === undefined ? { Accept: "application/json" } : { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    if (response.status === 503) throw new Error("Server push not configured. See docs/mobile-pwa.md.")
    if (response.status === 401) throw new Error("Sign in to a password-protected or paired Kanna server first.")
    throw new Error("Could not save background notifications. Try again when connected.")
  }
  return response.json() as Promise<T>
}

async function registration() {
  const worker = await navigator.serviceWorker.register("/push-sw.js", { scope: "/", updateViaCache: "none" })
  if (worker.active) return worker
  return new Promise<ServiceWorkerRegistration>((resolve, reject) => {
    const installing = worker.installing ?? worker.waiting
    if (!installing) { reject(new Error("Service worker unavailable")); return }
    const timer = window.setTimeout(() => { installing.removeEventListener("statechange", changed); reject(new Error("Service worker activation timed out")) }, 10_000)
    const changed = () => {
      if (installing.state === "activated" || installing.state === "redundant") {
        window.clearTimeout(timer)
        installing.removeEventListener("statechange", changed)
        if (installing.state === "activated") resolve(worker)
        else reject(new Error("Service worker could not activate"))
      }
    }
    installing.addEventListener("statechange", changed)
    changed()
  })
}

export async function enableWebPush() {
  if (!supportsWebPush()) throw new Error("Use HTTPS and a browser supporting Web Push. On iPhone, open the installed Home Screen app.")
  // Invoke before any await: iOS requires the explicit click's user activation.
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission
  if (permission !== "granted") throw new Error("Notifications blocked. Allow them in browser or iPhone notification settings.")
  const status = await request<PushState & { publicKey: string }>("status")
  const worker = await registration()
  let subscription = await worker.pushManager.getSubscription()
  let created = false
  if (!subscription) {
    const key = Uint8Array.from(atob(status.publicKey.replace(/-/g, "+").replace(/_/g, "/")), (character) => character.charCodeAt(0))
    subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    created = true
  }
  try {
    const state = await request<PushState>("subscribe", { subscription: subscription.toJSON() })
    setEnabled(true)
    await syncPushState(state, worker)
  } catch (error) {
    if (created) await subscription.unsubscribe().catch(() => false)
    throw error
  }
}

export async function disableWebPush() {
  if (!supportsWebPush()) { setEnabled(false); return }
  const worker = await navigator.serviceWorker.getRegistration("/push-sw.js")
  const subscription = await worker?.pushManager.getSubscription()
  // Persist server deletion first; an offline error must not claim success.
  if (subscription) {
    await request("unsubscribe", { endpoint: subscription.endpoint })
    await subscription.unsubscribe()
  }
  setEnabled(false)
  worker?.active?.postMessage({ type: "kanna-push-disabled" })
  await updateAppBadge(0)
}

async function updateAppBadge(count: number) {
  const badge = navigator as Navigator & { setAppBadge?: (count: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
  try {
    if (!count) await badge.clearAppBadge?.()
    else await badge.setAppBadge?.(count)
  } catch { /* Unsupported or blocked by platform policy. */ }
}

export async function syncPushState(state: PushState, worker?: ServiceWorkerRegistration) {
  const registration = worker ?? ("serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration("/push-sw.js") : undefined)
  registration?.active?.postMessage({ type: "kanna-push-state", state })
  await updateAppBadge(state.count)
}

export const getPushState = () => request<PushState>("status")
export const readPushCompletion = (chatId: string, completionId: string) => request<PushState>("read", { chatId, completionId })

/** Re-register only an already opted-in subscription; never asks permission. */
export async function restoreWebPush() {
  if (!isWebPushEnabled() || !supportsWebPush()) return false
  if (Notification.permission !== "granted") { setEnabled(false); return false }
  const worker = await registration()
  const subscription = await worker.pushManager.getSubscription()
  if (!subscription) { setEnabled(false); return false }
  await request("subscribe", { subscription: subscription.toJSON() })
  return true
}

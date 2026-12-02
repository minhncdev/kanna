import { afterEach, expect, test } from "bun:test"
import { disableWebPush, enableWebPush, isWebPushEnabled, restoreWebPush, supportsWebPush } from "./webPush"

const saved = new Map<string, PropertyDescriptor | undefined>()
function globalValue(key: string, value: unknown) {
  if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
}
afterEach(() => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  saved.clear()
})

function fixture(permission: NotificationPermission) {
  let prompts = 0
  let subscriptions = 0
  const requests: string[] = []
  const messages: unknown[] = []
  const subscription = { endpoint: "https://web.push.apple.com/synthetic", toJSON: () => ({ endpoint: "synthetic" }), unsubscribe: async () => true }
  const worker = { active: { postMessage: (data: unknown) => messages.push(data) }, pushManager: { getSubscription: async () => subscriptions ? subscription : null, subscribe: async () => { subscriptions++; return subscription } } }
  const win = Object.assign(new EventTarget(), { isSecureContext: true, PushManager: class {}, Notification: {}, setTimeout, clearTimeout })
  globalValue("window", win)
  globalValue("navigator", { serviceWorker: { register: async () => worker, getRegistration: async () => worker } })
  globalValue("Notification", { permission, requestPermission: async () => { prompts++; return "granted" } })
  globalValue("localStorage", { setItem() {}, getItem() { return null } })
  globalValue("fetch", async (url: string) => {
    requests.push(url)
    return Response.json({ publicKey: "AQ", revision: requests.length, count: 0, pending: [] })
  })
  return { requests, messages, prompts: () => prompts, subscriptions: () => subscriptions }
}

test("unsupported and denied platforms do not create subscriptions or send requests", async () => {
  globalValue("window", undefined)
  expect(supportsWebPush()).toBe(false)
  await expect(enableWebPush()).rejects.toThrow("HTTPS")
  const f = fixture("denied")
  await expect(enableWebPush()).rejects.toThrow("blocked")
  expect(f.prompts()).toBe(0)
  expect(f.requests).toHaveLength(0)
})

test("permission requested only by enable; opt-in restores silently and disable removes server first", async () => {
  const f = fixture("default")
  expect(await restoreWebPush()).toBe(false)
  expect(f.prompts()).toBe(0)
  await enableWebPush()
  expect(f.prompts()).toBe(1)
  expect(f.subscriptions()).toBe(1)
  expect(isWebPushEnabled()).toBe(true)
  globalValue("Notification", { permission: "granted" })
  expect(await restoreWebPush()).toBe(true)
  expect(f.prompts()).toBe(1)
  await disableWebPush()
  expect(isWebPushEnabled()).toBe(false)
  expect(f.requests.at(-1)).toBe("/api/web-push/unsubscribe")
  expect(f.messages.at(-1)).toEqual({ type: "kanna-push-disabled" })
})

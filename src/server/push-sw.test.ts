import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { createContext, runInContext } from "node:vm"

async function fixture() {
  const handlers = new Map<string, (event: any) => void>()
  let state: any = { revision: -1, count: 0 }
  const notifications: any[] = []
  const badges: number[] = []
  const navigations: string[] = []
  const self = {
    location: { origin: "https://kanna.example.test" },
    navigator: { setAppBadge: async (count: number) => { badges.push(count) }, clearAppBadge: async () => { badges.push(0) } },
    registration: {
      showNotification: async (title: string, options: any) => notifications.push({ title, ...options, close() { this.closed = true } }),
      getNotifications: async () => notifications,
    },
    clients: {
      matchAll: async () => [],
      openWindow: async (url: string) => { navigations.push(url) },
    },
    addEventListener: (type: string, callback: (event: any) => void) => handlers.set(type, callback),
  }
  const context = createContext({ self, URL, Set, Promise, console })
  runInContext(await readFile(new URL("../../public/push-sw.js", import.meta.url), "utf8"), context)
  context.mockRead = async () => state
  context.mockWrite = async (next: any) => { state = next }
  runInContext("readState = mockRead; writeState = mockWrite", context)
  const dispatch = async (type: string, event: any) => {
    let waiting = Promise.resolve()
    handlers.get(type)!({ ...event, waitUntil: (work: Promise<void>) => { waiting = work } })
    await waiting
  }
  const push = (payload: any) => dispatch("push", { data: { json: () => payload } })
  const sync = (next: any) => dispatch("message", { source: { url: self.location.origin }, data: { type: "kanna-push-state", state: next } })
  return { self, push, sync, dispatch, notifications, badges, navigations, getState: () => state }
}
const payload = (revision = 1, chatId = "synthetic-chat", count = 1) => ({ version: 1, revision, chatId, count, completionId: String(revision).padStart(43, "a"), outcome: "success", endedAt: revision })

test("worker generic lockscreen content, duplicate/out-of-order delivery, authoritative read/reset", async () => {
  const f = await fixture()
  await f.push(payload(2, "second", 2))
  await f.push(payload(1, "first", 1))
  await f.push(payload(2, "second", 2))
  expect(f.notifications).toHaveLength(2)
  expect(f.badges).toEqual([2, 2])
  expect(f.notifications[0].title).toBe("Kanna")
  expect(f.notifications[0].body).toBe("A chat has finished.")
  expect(f.notifications[0].renotify).toBe(false)
  await f.sync({ revision: 3, count: 1, pending: [{ completionId: payload(2).completionId }] })
  expect(f.notifications[1].closed).toBe(true)
  await f.sync({ revision: 4, count: 0, pending: [] })
  expect(f.badges.at(-1)).toBe(0)
  await f.push(payload(1, "stale-after-read"))
  expect(f.notifications).toHaveLength(2)
  await f.dispatch("message", { source: { url: f.self.location.origin }, data: { type: "kanna-push-disabled" } })
  await f.push(payload(5))
  expect(f.notifications).toHaveLength(2)
  await f.sync({ revision: 6, count: 0, pending: [] })
  await f.push({ ...payload(7), outcome: "failed" })
  expect(f.notifications.at(-1).body).toBe("A chat needs your attention.")
})

test("notification click routes only same-origin chat, never acknowledges unread on tap", async () => {
  const f = await fixture()
  await f.push(payload())
  const before = f.getState()
  await f.dispatch("notificationclick", { notification: f.notifications[0] })
  expect(f.navigations).toEqual(["https://kanna.example.test/chat/synthetic-chat"])
  expect(f.getState()).toBe(before)
  await f.dispatch("notificationclick", { notification: { close() {}, data: { href: "https://evil.test/" } } })
  expect(f.navigations).toHaveLength(1)
  await f.dispatch("message", { source: { url: "https://evil.test/" }, data: { type: "kanna-push-state", state: { revision: 99, count: 0 } } })
  expect(f.getState()).toBe(before)
})

test("worker ignores malformed/cancelled push and tolerates unsupported badges", async () => {
  const f = await fixture()
  Object.assign(f.self.navigator, { setAppBadge: undefined, clearAppBadge: undefined })
  await f.push({ ...payload(), outcome: "cancelled" })
  await f.push({ ...payload(), count: -1 })
  expect(f.notifications).toHaveLength(0)
  await f.push(payload())
  expect(f.notifications).toHaveLength(1)
})

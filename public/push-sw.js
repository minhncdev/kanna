/* No fetch handler: private chats and authenticated responses never enter a cache. */
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

let updates = Promise.resolve()
function serial(work) {
  const next = updates.then(work)
  updates = next.catch(() => {})
  return next
}

async function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("kanna-web-push", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("state")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function readState() {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction("state").objectStore("state").get("current")
      request.onsuccess = () => resolve(request.result || { revision: -1, count: 0 })
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}

async function writeState(value) {
  const db = await database()
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("state", "readwrite")
      transaction.objectStore("state").put(value, "current")
      transaction.oncomplete = resolve
      transaction.onabort = transaction.onerror = () => reject(transaction.error)
    })
  } finally { db.close() }
}

function validState(value) {
  return value && Number.isSafeInteger(value.revision) && value.revision >= 0
    && Number.isSafeInteger(value.count) && value.count >= 0
}

async function badge(count) {
  try {
    if (count === 0 && self.navigator.clearAppBadge) await self.navigator.clearAppBadge()
    else if (self.navigator.setAppBadge) await self.navigator.setAppBadge(count)
  } catch { /* Unsupported, denied, or disabled by OS policy. */ }
}

async function consumePush(payload) {
  if (!validState(payload) || payload.version !== 1 || typeof payload.chatId !== "string"
    || payload.chatId.length > 255 || !/^[A-Za-z0-9_-]{43}$/.test(payload.completionId)
    || !["success", "failed"].includes(payload.outcome)) return
  const previous = await readState()
  if (previous.disabled || payload.revision <= (previous.chatRevisions?.[payload.chatId] ?? -1)
    || (payload.revision <= (previous.syncedRevision ?? -1) && !previous.pending?.includes(payload.completionId))) return
  const href = `/chat/${encodeURIComponent(payload.chatId)}`
  await self.registration.showNotification("Kanna", {
    body: payload.outcome === "failed" ? "A chat needs your attention." : "A chat has finished.",
    icon: "/icon-192.png",
    tag: `kanna-completion-${payload.chatId}`,
    renotify: false,
    data: { href, completionId: payload.completionId },
  })
  const next = {
    ...previous,
    ...(payload.revision > previous.revision ? { revision: payload.revision, count: payload.count } : {}),
    chatRevisions: { ...previous.chatRevisions, [payload.chatId]: payload.revision },
  }
  await writeState(next)
  await badge(next.count)
  for (const client of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) client.postMessage({ type: "kanna-push-refresh" })
}

self.addEventListener("push", (event) => {
  event.waitUntil(serial(async () => {
    let payload
    try { payload = event.data?.json() } catch { return }
    await consumePush(payload)
  }))
})

self.addEventListener("message", (event) => {
  if (!event.source || new URL(event.source.url).origin !== self.location.origin) return
  const message = event.data
  if (message?.type === "kanna-push-disabled") {
    event.waitUntil(serial(async () => {
      await writeState({ revision: -1, count: 0, disabled: true })
      await badge(0)
      for (const notification of await self.registration.getNotifications()) if (notification.tag.startsWith("kanna-completion-")) notification.close()
    }))
    return
  }
  if (message?.type !== "kanna-push-state" || !validState(message.state)) return
  event.waitUntil(serial(async () => {
    const previous = await readState()
    if (message.state.revision < previous.revision) return
    await writeState({
      ...previous, revision: message.state.revision, count: message.state.count, disabled: false,
      syncedRevision: message.state.revision, pending: (message.state.pending || []).map((item) => item.completionId),
    })
    await badge(message.state.count)
    const pending = new Set((message.state.pending || []).map((item) => item.completionId))
    for (const notification of await self.registration.getNotifications()) {
      if (notification.tag.startsWith("kanna-completion-") && !pending.has(notification.data?.completionId)) notification.close()
    }
  }))
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  event.waitUntil((async () => {
    const href = event.notification.data?.href
    // Never follow arbitrary URLs or clear unread merely because a toast was tapped.
    if (typeof href !== "string" || !/^\/chat\/[^/?#]+$/.test(href)) return
    const url = new URL(href, self.location.origin)
    for (const client of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if (new URL(client.url).origin !== self.location.origin) continue
      await client.navigate(url.href)
      await client.focus()
      return
    }
    await self.clients.openWindow(url.href)
  })())
})

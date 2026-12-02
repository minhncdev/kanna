import { describe, expect, test } from "bun:test"
import { installMobileViewport, mobileViewportFrame } from "./mobileViewport"

const portrait = { height: 844, width: 390 }
const viewport = { ...portrait, offsetTop: 0, scale: 1 }

describe("mobile viewport geometry", () => {
  test("uses full layout after keyboard closes, even with a stale visual offset", () => {
    expect(mobileViewportFrame(portrait, { ...viewport, height: 510, offsetTop: 300 }, false))
      .toEqual({ height: 844, top: 0, keyboard: false })
  })
  test("keeps a real keyboard above its visual bottom without a second bottom inset", () => {
    expect(mobileViewportFrame(portrait, { ...viewport, height: 510, offsetTop: 30 }, true))
      .toEqual({ height: 510, top: 30, keyboard: true })
  })
  test("orientation ignores stale portrait geometry, then accepts landscape keyboard", () => {
    const landscape = { height: 390, width: 844 }
    expect(mobileViewportFrame(landscape, viewport, true)).toEqual({ height: 390, top: 0, keyboard: false })
    expect(mobileViewportFrame(landscape, { ...viewport, ...landscape, height: 220 }, true)).toEqual({ height: 220, top: 0, keyboard: true })
  })
  test("supports no VisualViewport and leaves pinch zoom alone", () => {
    expect(mobileViewportFrame(portrait, null, true)).toEqual({ height: 844, top: 0, keyboard: false })
    expect(mobileViewportFrame(portrait, { ...viewport, scale: 2 }, true)).toBeNull()
  })
})

function environment() {
  const properties = new Map<string, string>()
  const win = Object.assign(new EventTarget(), {
    innerHeight: 844, innerWidth: 390, scrollY: 0, scrollX: 0,
    visualViewport: Object.assign(new EventTarget(), viewport),
    matchMedia: () => media,
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++id, callback); return id },
    cancelAnimationFrame: (key: number) => { frames.delete(key) },
    setTimeout: (callback: () => void) => { timers.set(++id, callback); return id },
    clearTimeout: (key: number) => { timers.delete(key) },
    scrollTo: () => { win.scrollY = win.scrollX = 0 },
  })
  const media = Object.assign(new EventTarget(), { matches: true })
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible", activeElement: null,
    documentElement: { style: { setProperty: (key: string, value: string) => properties.set(key, value), removeProperty: (key: string) => properties.delete(key) } },
  })
  let id = 0
  const frames = new Map<number, FrameRequestCallback>()
  const timers = new Map<number, () => void>()
  const flush = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((callback) => callback(0)) }
  return { win, doc, media, properties, frames, timers, flush }
}

test("resume paths remeasure, repeated background does not leak work or touch nested scroll/focus", () => {
  const env = environment()
  const stop = installMobileViewport(env.win as unknown as Window, env.doc as unknown as Document)
  for (const type of ["pageshow", "focus", "resize", "orientationchange"]) {
    env.win.innerHeight = 544
    env.win.dispatchEvent(new Event(type))
    env.flush()
    expect(env.properties.get("--app-height")).toBe("544px")
    env.win.innerHeight = 844
    for (const callback of [...env.timers.values()]) callback()
    env.flush()
    expect(env.properties.get("--app-height")).toBe("844px")
  }
  for (let i = 0; i < 3; i++) {
    env.doc.visibilityState = "hidden"
    env.doc.dispatchEvent(new Event("visibilitychange"))
    expect(env.timers.size).toBe(0)
    env.doc.visibilityState = "visible"
    env.doc.dispatchEvent(new Event("visibilitychange"))
    env.flush()
    expect(env.timers.size).toBe(3)
  }
  env.win.scrollY = 300
  env.win.visualViewport.dispatchEvent(new Event("scroll"))
  env.flush()
  expect(env.win.scrollY).toBe(0)
  expect(env.doc.activeElement).toBeNull()
  env.media.matches = false
  env.media.dispatchEvent(new Event("change"))
  env.flush()
  expect(env.properties.size).toBe(0)
  stop()
  expect(env.frames.size).toBe(0)
  expect(env.timers.size).toBe(0)
})

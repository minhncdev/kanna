import { expect, test } from "bun:test"
import { canReadPushCompletion } from "./useWebPushChat"

test("read requires rendered, focused, visible transcript at its end", () => {
  const doc = { visibilityState: "visible" as DocumentVisibilityState, hasFocus: () => true }
  const viewport = { clientHeight: 400, scrollHeight: 1000, scrollTop: 600 }
  expect(canReadPushCompletion(doc, true, viewport)).toBe(true)
  expect(canReadPushCompletion({ ...doc, visibilityState: "hidden" }, true, viewport)).toBe(false)
  expect(canReadPushCompletion({ ...doc, hasFocus: () => false }, true, viewport)).toBe(false)
  expect(canReadPushCompletion(doc, false, viewport)).toBe(false)
  expect(canReadPushCompletion(doc, true, { ...viewport, scrollTop: 200 })).toBe(false)
  expect(canReadPushCompletion(doc, true, null)).toBe(false)
})

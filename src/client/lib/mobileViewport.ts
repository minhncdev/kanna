interface ViewportSize {
  height: number
  width: number
  offsetTop: number
  scale: number
}

export function mobileViewportFrame(
  layout: { height: number; width: number },
  viewport: ViewportSize | null,
  editable: boolean,
) {
  // Leave pinch zoom to the browser; resizing the app would cancel the zoom.
  if (viewport && Math.abs(viewport.scale - 1) > 0.01) return null
  const usable = viewport && viewport.height > 0 && Math.abs(viewport.width - layout.width) < 2
  const keyboard = Boolean(usable && editable && layout.height - viewport!.height > 80)
  return {
    height: keyboard ? Math.min(layout.height, viewport!.height) : layout.height,
    top: keyboard ? Math.max(0, Math.min(viewport!.offsetTop, layout.height - viewport!.height)) : 0,
    keyboard,
  }
}

export function isKeyboardEditable(element: Element | null) {
  if (!element) return false
  if (element instanceof HTMLElement && element.isContentEditable) return true
  if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly
  return element instanceof HTMLInputElement && !element.disabled && !element.readOnly
    && !["button", "checkbox", "color", "date", "file", "hidden", "image", "month", "radio", "range", "reset", "submit", "time", "week"].includes(element.type)
}

/** The document never scrolls; transcript and settings keep their own scroll positions. */
export function installMobileViewport(win: Window = window, doc: Document = document) {
  const media = win.matchMedia("(max-width: 767px)")
  const viewport = win.visualViewport
  const style = doc.documentElement.style
  let frame = 0
  let timers: number[] = []
  const clearTimers = () => {
    timers.forEach((timer) => win.clearTimeout(timer))
    timers = []
  }
  const measure = () => {
    frame = 0
    if (doc.visibilityState === "hidden") return
    if (!media.matches) {
      style.removeProperty("--app-height")
      style.removeProperty("--app-top")
      style.removeProperty("--app-safe-bottom")
      return
    }
    const next = mobileViewportFrame(
      { height: win.innerHeight, width: win.innerWidth }, viewport, isKeyboardEditable(doc.activeElement),
    )
    if (!next) return
    style.setProperty("--app-height", `${next.height}px`)
    style.setProperty("--app-top", `${next.top}px`)
    style.setProperty("--app-safe-bottom", next.keyboard ? "0px" : "env(safe-area-inset-bottom, 0px)")
    if (!next.keyboard && (win.scrollY || win.scrollX)) win.scrollTo(0, 0)
  }
  const schedule = () => {
    if (!frame) frame = win.requestAnimationFrame(measure)
  }
  const settle = () => {
    clearTimers()
    schedule()
    // WebKit can restore viewport metrics after pageshow/focus, without a resize.
    timers = [100, 350, 1000].map((delay) => win.setTimeout(schedule, delay))
  }
  const hide = () => {
    clearTimers()
    win.cancelAnimationFrame(frame)
    frame = 0
  }
  const visibility = () => doc.visibilityState === "hidden" ? hide() : settle()
  win.addEventListener("pageshow", settle)
  win.addEventListener("pagehide", hide)
  win.addEventListener("focus", settle)
  win.addEventListener("resize", settle)
  win.addEventListener("orientationchange", settle)
  doc.addEventListener("visibilitychange", visibility)
  doc.addEventListener("focusin", settle)
  doc.addEventListener("focusout", settle)
  viewport?.addEventListener("resize", schedule)
  viewport?.addEventListener("scroll", schedule)
  media.addEventListener("change", settle)
  measure()
  return () => {
    hide()
    win.removeEventListener("pageshow", settle)
    win.removeEventListener("pagehide", hide)
    win.removeEventListener("focus", settle)
    win.removeEventListener("resize", settle)
    win.removeEventListener("orientationchange", settle)
    doc.removeEventListener("visibilitychange", visibility)
    doc.removeEventListener("focusin", settle)
    doc.removeEventListener("focusout", settle)
    viewport?.removeEventListener("resize", schedule)
    viewport?.removeEventListener("scroll", schedule)
    media.removeEventListener("change", settle)
    for (const property of ["--app-height", "--app-top", "--app-safe-bottom"]) style.removeProperty(property)
  }
}

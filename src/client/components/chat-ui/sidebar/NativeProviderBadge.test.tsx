import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { NativeProviderBadge } from "./NativeProviderBadge"

for (const provider of ["codex", "claude", "qoder"] as const) {
  test(`${provider} badge includes visible provider name, decorative house icon, light and dark tones`, () => {
    const html = renderToStaticMarkup(<NativeProviderBadge provider={provider} />)
    expect(html).toContain(provider === "codex" ? "Codex" : provider === "claude" ? "Claude" : "Qoder")
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain("dark:text-")
    expect(html).not.toContain("truncate")
  })
}

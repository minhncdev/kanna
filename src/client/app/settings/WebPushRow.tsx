import { useEffect, useState } from "react"
import { disableWebPush, enableWebPush, isWebPushEnabled, supportsWebPush } from "../../lib/webPush"
import { SettingsActionButton, SettingsRow } from "./shared"

export function WebPushRow() {
  const [enabled, setEnabled] = useState(isWebPushEnabled)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const update = () => setEnabled(isWebPushEnabled())
    window.addEventListener("kanna-push-change", update)
    return () => window.removeEventListener("kanna-push-change", update)
  }, [])
  async function toggle() {
    setBusy(true)
    setError(null)
    try {
      if (enabled) await disableWebPush()
      else await enableWebPush()
      setEnabled(isWebPushEnabled())
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update notifications.") }
    finally { setBusy(false) }
  }
  return (
    <SettingsRow title="Background notifications" description={
      <span>
        Generic alerts and unread chat badges on this device. On iPhone, use the Home Screen app.
        {!supportsWebPush() ? <span className="block">Web Push requires HTTPS and browser support.</span> : null}
        {error ? <span role="alert" className="block text-destructive">{error}</span> : null}
      </span>
    }>
      <SettingsActionButton disabled={busy || !supportsWebPush()} onClick={() => void toggle()}>
        {busy ? "Saving..." : enabled ? "Disable" : "Enable"}
      </SettingsActionButton>
    </SettingsRow>
  )
}

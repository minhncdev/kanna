import type { AgentProvider } from "../../../../shared/types"
import { PROVIDER_ICONS } from "../../provider-icons"

const tones = {
  codex: "bg-sky-500/10 text-sky-800 dark:text-sky-300",
  claude: "bg-orange-500/10 text-orange-800 dark:text-orange-300",
  qoder: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
}

export function NativeProviderBadge({ provider }: { provider: AgentProvider }) {
  const Icon = PROVIDER_ICONS[provider]
  const label = provider === "claude" ? "Claude" : provider === "codex" ? "Codex" : provider === "qoder" ? "Qoder" : provider
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${tones[provider as keyof typeof tones] ?? "bg-muted text-muted-foreground"}`}>
    <Icon className="size-3" /><span>{label}</span>
  </span>
}

import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { BrowserRouter } from "react-router-dom"
import "@fontsource-variable/bricolage-grotesque"
import { App } from "./client/app/App"
import { ThemeProvider } from "./client/hooks/useTheme"
import "@xterm/xterm/css/xterm.css"
import "./index.css"
import { installMobileViewport } from "./client/lib/mobileViewport"

const stopMobileViewport = installMobileViewport()
if (import.meta.hot) import.meta.hot.dispose(stopMobileViewport)

const container = document.getElementById("root")

if (!container) {
  throw new Error("Missing #root")
}

createRoot(container).render(
  <StrictMode>
    <BrowserRouter>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </BrowserRouter>
  </StrictMode>
)

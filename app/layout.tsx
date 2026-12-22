import { workScope } from "@/lib/workspace/server";
import { WorkProvider } from "./WorkAccess";

import type {
  Metadata,
} from "next";

import WorkspaceRouteFrame from "./WorkspaceRouteFrame";
import WorkspaceHints from "./ui/WorkspaceHints";
import { SIDEBAR_COLLAPSED_KEY } from "./ui/sidebar-motion";
import { defaultPalette, systemDarkQuery, themeModeKey, themePaletteCss, themePaletteKey, themePalettes } from "./ui/theme-palettes";

import "./globals.css";
import "./ui/tokens.css";
import "./ui/enot-table.css";

// ============================================================
// МЕТАДАННЫЕ
// ============================================================

export const metadata: Metadata = {
  // The route frame and workspace render a single React title with the live unread count.
  applicationName: "ПАНДА",
  description:
    "Автоматизация отдела закупа",
};

// ============================================================
// ИНИЦИАЛИЗАЦИЯ ТЕМЫ
// ============================================================

const themeScript = `
(function () {
  var root = document.documentElement;
  var query = window.matchMedia(${JSON.stringify(systemDarkQuery)});
  var modeKey = ${JSON.stringify(themeModeKey)};
  var paletteKey = ${JSON.stringify(themePaletteKey)};
  var palettes = ${JSON.stringify(themePalettes.map(({ id }) => id))};

  function applyMode(mode) {
    var preference = mode === "dark" || mode === "light" ? mode : "system";
    var theme = preference === "system" ? (query.matches ? "dark" : "light") : preference;
    root.dataset.themeMode = preference;
    root.dataset.theme = theme;
    root.classList.toggle("dark", theme === "dark");
  }

  function applyPalette(palette) {
    root.dataset.palette = palettes.includes(palette) ? palette : ${JSON.stringify(defaultPalette)};
  }

  var savedMode;
  var savedPalette;
  try {
    savedMode = localStorage.getItem(modeKey);
    savedPalette = localStorage.getItem(paletteKey);
    root.toggleAttribute("data-workspace-sidebar-collapsed",
      localStorage.getItem(${JSON.stringify(SIDEBAR_COLLAPSED_KEY)}) === "1");
  } catch {}
  applyMode(savedMode);
  applyPalette(savedPalette);

  query.addEventListener("change", function () {
    if (root.dataset.themeMode === "system") applyMode("system");
  });
  window.addEventListener("storage", function (event) {
    if (event.key === modeKey || event.key === null) applyMode(event.newValue);
    if (event.key === paletteKey || event.key === null) applyPalette(event.newValue);
  });
})();
`;

// ============================================================
// ГЛАВНЫЙ LAYOUT ПРИЛОЖЕНИЯ
// ============================================================

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ru"
      suppressHydrationWarning
    >
      <head>
        <style>{themePaletteCss}</style>
        <script
          dangerouslySetInnerHTML={{
            __html: themeScript,
          }}
        />
      </head>

      <body>
        <WorkspaceHints />
        <WorkProvider value={await workScope()}>
        <WorkspaceRouteFrame>
          {children}
        </WorkspaceRouteFrame>
        </WorkProvider>
      </body>
    </html>
  );
}

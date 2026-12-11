"use client";

import { useSyncExternalStore } from "react";
import { defaultPalette, systemDarkQuery, themeModeKey, themePaletteKey, type PaletteId, type Theme, type ThemeMode } from "./theme-palettes";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-theme-mode", "data-palette"],
  });
  return () => observer.disconnect();
}

const defaultSnapshot = "light|system|" + defaultPalette;

function snapshot() {
  const root = document.documentElement.dataset;
  return [root.theme ?? "light", root.themeMode ?? "system", root.palette ?? defaultPalette].join("|");
}

export function useThemePreferences() {
  const current = useSyncExternalStore(subscribe, snapshot, () => defaultSnapshot);
  const [theme, mode, palette] = current.split("|") as [Theme, ThemeMode, PaletteId];
  return { theme, mode, palette };
}

export function setThemeMode(mode: ThemeMode) {
  const root = document.documentElement;
  const theme = mode === "system" ? (window.matchMedia(systemDarkQuery).matches ? "dark" : "light") : mode;
  root.dataset.themeMode = mode;
  root.dataset.theme = theme;
  root.classList.toggle("dark", theme === "dark");
  try {
    localStorage.setItem(themeModeKey, mode);
    if (mode === "system") localStorage.removeItem("theme");
    else localStorage.setItem("theme", mode);
  } catch {
    // Appearance still applies in the active document.
  }
}

export function setThemePalette(palette: PaletteId) {
  document.documentElement.dataset.palette = palette;
  try {
    localStorage.setItem(themePaletteKey, palette);
  } catch {
    // Appearance still applies in the active document.
  }
}

"use client";

import { setThemeMode, useThemePreferences } from "./ui/theme-preferences";

export default function ThemeToggle() {
  const { theme } = useThemePreferences();
  const toggleTheme = () => setThemeMode(theme === "dark" ? "light" : "dark");

  return (
    <button
      className="theme-toggle"
      type="button"
      onClick={toggleTheme}
      aria-label="Переключить тему"
    >
      {theme === "dark"
        ? "☀ Светлая"
        : "☾ Тёмная"}
    </button>
  );
}

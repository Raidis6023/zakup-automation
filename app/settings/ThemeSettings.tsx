"use client";

import { themePalettes, type ThemeMode } from "../ui/theme-palettes";
import { setThemeMode, setThemePalette, useThemePreferences } from "../ui/theme-preferences";
import styles from "./settings.module.css";

const modes = [
  ["system", "Системный"],
  ["light", "Светлый"],
  ["dark", "Тёмный"],
] as const satisfies readonly [ThemeMode, string][];

export default function ThemeSettings() {
  const { theme, mode, palette } = useThemePreferences();

  return (
    <div className={styles.settings}>
      <section aria-labelledby="theme-mode">
        <h2 id="theme-mode">Режим</h2>
        <div className={styles.modes} role="group" aria-labelledby="theme-mode">
          {modes.map(([id, name]) => (
            <button type="button" key={id} aria-pressed={mode === id} onClick={() => setThemeMode(id)}>
              {name}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="theme-palette">
        <h2 id="theme-palette">Палитра</h2>
        <div className={styles.preview} aria-label="Превью темы на странице закупа">
          <div className={styles.previewSidebar}>
            <strong>ПАНДА</strong>
            <span>Список артикулов</span>
            <span className={styles.previewActive}>Закуп</span>
            <span>ВЭД</span>
          </div>
          <div className={styles.previewContent}>
            <strong className={styles.previewTitle}>Китай — расчёт потребности</strong>
            <span className={styles.previewAction}>Рассчитать потребность</span>
            <div className={styles.previewSummary}>
              <span>Контейнер <strong>68 м³</strong></span>
              <span>Заполняемость <strong>67,998 / 68 м³</strong></span>
              <progress className="workspace-progress" aria-label="Заполняемость контейнера" max={68} value={67.998} />
            </div>
            <table className={styles.previewTable}>
              <thead><tr><th>Товар</th><th>На складах</th><th>Потребность</th></tr></thead>
              <tbody>
                <tr><td>AVD-GS50R</td><td>3 680</td><td>43</td></tr>
                <tr><td>Короб для хранения</td><td>1 500</td><td>688</td></tr>
                <tr><td>Бассейн каркасный</td><td>0</td><td>4</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className={`${styles.palettes} workspace-scrollport`} role="group" aria-labelledby="theme-palette">
          {themePalettes.map(({ id, name }) => (
            <button type="button" key={id} aria-pressed={id === palette} onClick={() => setThemePalette(id)}>
              <span className={styles.swatch} data-swatch-palette={id} data-swatch-mode={theme} aria-hidden="true">
                <span className={styles.swatchSidebar} />
                <span className={styles.swatchContent}><i /><i /><i /></span>
              </span>
              <span>{name}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

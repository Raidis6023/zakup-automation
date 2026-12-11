import PageHeader from "../ui/PageHeader";
import ThemeSettings from "./ThemeSettings";
import styles from "./settings.module.css";

export default function SettingsPage() {
  return (
    <main className="page">
      <PageHeader title="Темы оформления" />
      <ul className={styles.sections}>
        <li aria-current="page">Темы оформления</li>
        <li>Фон чата</li>
      </ul>
      <ThemeSettings />
    </main>
  );
}

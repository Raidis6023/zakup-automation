import PageHeader from "../ui/PageHeader";
import styles from "./settings.module.css";

export default function SettingsPage() {
  return (
    <main className="page">
      <PageHeader title="Настройки" />
      <ul className={styles.sections}>
        <li>Темы оформления</li>
        <li>Фон чата</li>
      </ul>
    </main>
  );
}

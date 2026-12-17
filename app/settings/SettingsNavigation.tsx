import Link from "next/link";
import styles from "./settings.module.css";

export default function SettingsNavigation({ current }: { current: "theme" | "chat" | "notifications" }) {
  return (
    <nav aria-label="Разделы настроек">
      <ul className={styles.sections}>
        <li><Link href="/settings" aria-current={current === "theme" ? "page" : undefined}>Темы оформления</Link></li>
        <li><Link href="/settings/chat-background" aria-current={current === "chat" ? "page" : undefined}>Фон чата</Link></li>
        <li><Link href="/settings/notifications" aria-current={current === "notifications" ? "page" : undefined}>Уведомления</Link></li>
      </ul>
    </nav>
  );
}

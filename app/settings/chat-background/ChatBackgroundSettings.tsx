"use client";

import ChatWallpaper from "../../messenger/ChatWallpaper";
import { chatWallpapers, setChatWallpaper, useChatWallpaper } from "../../messenger/chat-wallpaper-preferences";
import messengerStyles from "../../messenger/messenger.module.css";
import styles from "../settings.module.css";

export default function ChatBackgroundSettings({ userId }: { userId: string }) {
  const selected = useChatWallpaper(userId);

  return (
    <div className={`${styles.settings} ${styles.wallpaperSettings}`}>
      <section aria-labelledby="wallpaper-settings">
        <h2 id="wallpaper-settings">Фон переписки</h2>
        <div className={`${styles.wallpaperPreview} ${messengerStyles.messageColors}`} aria-label="Предпросмотр переписки">
          <ChatWallpaper wallpaper={selected} preview />
          <div className={`${styles.previewDate} ${messengerStyles.date}`}><time dateTime="12-11">11 декабря</time></div>
          <div className={messengerStyles.message}>Привет! Отправил сверку остатков.</div>
          <div className={messengerStyles.ownMessage}>Спасибо, посмотрю до обеда.</div>
        </div>
        <div className={`${styles.palettes} workspace-scrollport`} role="group" aria-labelledby="wallpaper-settings">
          {chatWallpapers.map(wallpaper => (
            <button type="button" key={wallpaper.id} aria-pressed={wallpaper.id === selected.id}
              onClick={() => setChatWallpaper(userId, wallpaper)}>
              <span className={styles.wallpaperSwatch}>
                <ChatWallpaper wallpaper={wallpaper} thumbnail preview />
              </span>
              <span>{wallpaper.name}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

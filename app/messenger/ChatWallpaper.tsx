import type { CSSProperties } from "react";
import { defaultWallpaper } from "./chat-wallpaper-preferences";
import styles from "./ChatWallpaper.module.css";

type WallpaperArt = { id: string; strength: number };

export default function ChatWallpaper({ wallpaper, thumbnail = false }: { wallpaper: WallpaperArt; thumbnail?: boolean }) {
  const url = `/panda/chat-wallpapers/${wallpaper.id}${thumbnail ? "-thumb" : ""}.webp`;
  return (
    <span
      aria-hidden="true"
      className={styles.wallpaper}
      data-logo={wallpaper.id === defaultWallpaper.id}
      data-thumbnail={thumbnail}
      style={{ "--chat-wallpaper-image": `url("${url}")`, "--chat-wallpaper-strength": wallpaper.strength } as CSSProperties}
    />
  );
}

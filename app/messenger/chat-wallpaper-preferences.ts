"use client";

import { useCallback, useSyncExternalStore } from "react";

import { chatWallpapers, defaultWallpaper, type ChatWallpaper } from "./wallpaper-catalog";
export { chatWallpapers, defaultWallpaper };
const changeEvent = "panda-chat-wallpaper-change";
const sessionChoices = new Map<string, ChatWallpaper>();

function storageKey(userId: string) {
  return "panda-chat-wallpaper:" + userId;
}

export function setChatWallpaper(userId: string, wallpaper: ChatWallpaper) {
  const key = storageKey(userId);
  try {
    localStorage.setItem(key, wallpaper.id);
    sessionChoices.delete(key);
  } catch {
    sessionChoices.set(key, wallpaper);
  }
  window.dispatchEvent(new CustomEvent(changeEvent, { detail: key }));
}

export function useChatWallpaper(userId: string) {
  const key = storageKey(userId);
  const subscribe = useCallback((onChange: () => void) => {
    const onLocal = (event: Event) => {
      if ((event as CustomEvent<string>).detail === key) onChange();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) onChange();
    };
    window.addEventListener(changeEvent, onLocal);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(changeEvent, onLocal);
      window.removeEventListener("storage", onStorage);
    };
  }, [key]);
  const snapshot = useCallback(() => {
    const sessionChoice = sessionChoices.get(key);
    if (sessionChoice) return sessionChoice;
    try {
      const id = localStorage.getItem(key);
      return chatWallpapers.find(wallpaper => wallpaper.id === id) ?? defaultWallpaper;
    } catch {
      return defaultWallpaper;
    }
  }, [key]);
  return useSyncExternalStore(subscribe, snapshot, () => defaultWallpaper);
}

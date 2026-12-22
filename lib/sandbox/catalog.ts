// A changed implementation gets a new feature ID and starts unpublished.
export const features = {
  driveFavorites: {
    id: "ved.documents.favorite-menu.v1",
    title: "Избранное в меню документа",
    description: "Добавление и удаление из избранного через меню файла или папки.",
    href: "/sandbox/ved/documents",
  },
} as const;
export type Stage = "verified" | "published" | "disabled";
export const transitions = {
  draft: "verified", verified: "published", published: "disabled", disabled: "verified"
} as const;
export const stageLabel = {
  draft: "На проверке", verified: "Проверено", published: "Выпущено", disabled: "Отключено"
};

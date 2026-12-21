export type ChatWallpaper = { id: string; name: string; strength: number };

export const chatWallpapers: readonly ChatWallpaper[] = [
  { id: "00", name: "Базовый · Логотип ПАНДА", strength: 0.48 },
  { id: "01", name: "Топография", strength: 0.37 },
  { id: "03", name: "Орбиты", strength: 0.16 },
  { id: "04", name: "Диагонали", strength: 0.28 },
  { id: "05", name: "Радиоволны", strength: 0.095 },
  { id: "07", name: "Песчаные дюны", strength: 0.17 },
  { id: "08", name: "Дымка", strength: 0.18 },
  { id: "09", name: "ПАНДА в линиях", strength: 0.085 },
  { id: "10", name: "Архитектурная сетка", strength: 0.25 },
  { id: "11", name: "Маршруты", strength: 0.25 },
  { id: "12", name: "Листья", strength: 0.25 },
  { id: "13", name: "Шестиугольники", strength: 0.23 },
  { id: "15", name: "Закладки", strength: 0.27 },
  { id: "16", name: "Слоёный камень", strength: 0.25 },
  { id: "18", name: "Горы", strength: 0.27 },
  { id: "19", name: "Схема поставки", strength: 0.24 },
  { id: "20", name: "Китайские облака", strength: 0.22 },
];

export const defaultWallpaper = chatWallpapers[0];

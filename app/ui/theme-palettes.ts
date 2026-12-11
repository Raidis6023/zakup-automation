type PaletteColors = readonly [
  page: string, chrome: string, surface: string, border: string, text: string,
  muted: string, primary: string, primaryText: string, accent: string, selection: string,
];

type ThemePalette = {
  id: string;
  name: string;
  light: PaletteColors;
  dark: PaletteColors;
};

export const defaultPalette = "graphite-copper";
export const themeModes = ["light", "dark"] as const;
export type Theme = (typeof themeModes)[number];
export type ThemeMode = Theme | "system";

export const themePalettes = [
  {
    id: defaultPalette, name: "Графит и медь",
    light: ["#eceef0", "#e2e4e7", "#fafafb", "#cdd1d6", "#24272b", "#595d65", "#e39468", "#261811", "#984523", "#f2d8ca"],
    dark: ["#171819", "#1e1f21", "#222426", "#3b3e42", "#f3f0ed", "#b8b8bc", "#e39468", "#261811", "#e39468", "#4b342d"],
  },
  {
    id: "porcelain-champagne", name: "Фарфор и шампань",
    light: ["#f3eee5", "#e9e0d3", "#fffbf4", "#d9cbb8", "#2c2520", "#615548", "#e7bd87", "#2c2520", "#81552a", "#e9d1af"],
    dark: ["#1b1713", "#211c16", "#2b241d", "#4f4134", "#faf0e2", "#c9b7a2", "#e7bd87", "#25190d", "#e7bd87", "#453424"],
  },
  {
    id: "paper-cobalt", name: "Бумага и кобальт",
    light: ["#eaf0f8", "#e3ecfa", "#fafcff", "#c6d4eb", "#182842", "#4b5e7c", "#2559c7", "#ffffff", "#2559c7", "#d3e1fc"],
    dark: ["#111827", "#162034", "#1b2940", "#334766", "#f0f5ff", "#aec1dc", "#6b96ff", "#111d34", "#8aacff", "#243f70"],
  },
  {
    id: "stone-sage", name: "Камень и шалфей",
    light: ["#e7ece5", "#dce7db", "#f6f9f3", "#c6d4c5", "#25382d", "#4c6254", "#3b6652", "#ffffff", "#315944", "#cbddcd"],
    dark: ["#1a201b", "#202920", "#29332a", "#435448", "#ebf0e8", "#bdc9bd", "#abc3a7", "#1a291d", "#abc3a7", "#3a5041"],
  },
  {
    id: "linen-terracotta", name: "Лён и терракота",
    light: ["#f2e6de", "#eedcd2", "#fff8f2", "#ddc8bc", "#382823", "#66524c", "#a34737", "#ffffff", "#963e30", "#eac4b5"],
    dark: ["#211917", "#2a1d19", "#352521", "#63463b", "#fff1e8", "#ceb8ac", "#e89780", "#2e1b14", "#f0a58e", "#56382f"],
  },
  {
    id: "mist-iris", name: "Туман и ирис",
    light: ["#ebe8f3", "#e4ddf1", "#fbf9ff", "#d4c8e6", "#28243a", "#55496d", "#674aa3", "#ffffff", "#674aa3", "#dcd0f3"],
    dark: ["#201f2d", "#272436", "#302d42", "#514a68", "#f3effc", "#c7bcd8", "#b597e9", "#231935", "#c0a5ef", "#4b3b63"],
  },
  {
    id: "ocean", name: "Океан",
    light: ["#e7f2f4", "#d7ebee", "#f7fdff", "#bdd9de", "#18323a", "#4c6870", "#176c69", "#ffffff", "#176c69", "#c4e4e4"],
    dark: ["#101c24", "#112631", "#172a34", "#31505b", "#e6f3f4", "#acc2c8", "#62d5c6", "#132c31", "#62d5c6", "#234b52"],
  },
  {
    id: "ink-lavender", name: "Чернила и лаванда",
    light: ["#e7e8f4", "#dbddf0", "#f8f8fe", "#cbd0e8", "#222547", "#545b7b", "#5345a4", "#ffffff", "#5345a4", "#d9d4f5"],
    dark: ["#141424", "#1c1a32", "#22203a", "#3e385e", "#f1edfe", "#bcb4d3", "#b6a1f1", "#211a37", "#b6a1f1", "#3e345f"],
  },
  {
    id: "malachite", name: "Малахит",
    light: ["#e1f0e9", "#d0e8dc", "#f6fcf8", "#bbdbcc", "#18372a", "#4c6c5d", "#226c50", "#ffffff", "#226c50", "#bfe3d0"],
    dark: ["#141e1a", "#172622", "#20302a", "#375146", "#ebf4ee", "#b2c7bc", "#8dcca9", "#1c3226", "#8dcca9", "#2d5143"],
  },
  {
    id: "plum-rose", name: "Слива и роза",
    light: ["#f2e6ed", "#eedae5", "#fff9fc", "#ddc5d3", "#382437", "#6d5264", "#8d435f", "#ffffff", "#8d435f", "#eacbda"],
    dark: ["#211820", "#291d28", "#31242e", "#503d4b", "#f8ecf2", "#cdb8c5", "#e5adc2", "#33212e", "#e5adc2", "#56374a"],
  },
] as const satisfies readonly ThemePalette[];

export type PaletteId = (typeof themePalettes)[number]["id"];

export const themeModeKey = "zakup-theme";
export const themePaletteKey = "panda-theme-palette";
export const systemDarkQuery = "(prefers-color-scheme: dark)";

const colorNames = ["page", "chrome", "surface", "border", "text", "muted", "primary", "primary-text", "accent", "selection"] as const;

export const themePaletteCss = themePalettes.flatMap(palette => themeModes.map(mode => {
  const selector = 'html[data-theme="' + mode + '"][data-palette="' + palette.id + '"]';
  const swatch = '[data-swatch-mode="' + mode + '"][data-swatch-palette="' + palette.id + '"]';
  const colors = colorNames.map((name, index) => '--ui-theme-' + name + ':' + palette[mode][index]).join(';');
  return selector + ',' + swatch + '{' + colors + ';color-scheme:' + mode + '}';
})).join('\n');

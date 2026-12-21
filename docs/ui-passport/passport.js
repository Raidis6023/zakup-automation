"use strict";

const $ = (selector) => document.querySelector(selector);
const root = document.documentElement;
const currentTheme = () => root.dataset.theme;
const file = (name) => "shots/" + name + ".jpg";
const make = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
};

const examples = [
  ["line", "Фильтры", "Поиск и фильтр потребности", "/zakup", "zakup/ChinaTransportPlanClient.tsx",
    "Заголовок слева, поля справа. При 1366 px поиск занимает 260 × 32 px, выбор — 252 × 32 px. Зазор 8 px. Новый фильтр добавляйте в эту группу. Перенесите её до столкновения с заголовком.", true],
  ["picker", "Фильтры", "Выбор одного значения", "/zakup", "ui/WorkspaceDateFields.tsx",
    "ChoiceField отмечает выбранную строку заливкой и галочкой справа. Высота пункта 34 px. Проверьте стрелки, длинное значение, Escape и возврат фокуса."],
  ["calendar", "Фильтры", "Календарь", "/sku-list", "ui/WorkspaceDateFields.tsx",
    "DateField открывает календарь шириной 320 px. Проверьте его рядом с правым краем и у нижней границы окна. Закрытие без выбора сохраняет период."],
  ["sku", "Фильтры", "Фильтры всего каталога", "/sku-list", "sku-list/SkuListTabsClient.tsx",
    "Вкладки площадок и период образуют первый ряд. Поиск и статус стоят ниже. Высота вкладок и поиска 38 px. При добавлении фильтра сохраните место для названия товара.", true],
  ["manager-dark", "Фильтры", "Период отчёта", "/manager", "manager/Manager.tsx",
    "Можно выбрать несколько площадок. Кнопки 32 px и поля дат 36 px выровнены по центру. На главной период относится к отдельной карточке."],
  ["cabinets", "Фильтры", "Кабинеты маркетплейса", "/sales/wildberries", "ui/MarketplaceCabinets.tsx",
    "Текущий кабинет отмечен заливкой. Недоступный вариант остаётся видимым и отключённым. Группа есть у Wildberries и Ozon."],
  ["primary", "Действия", "Основное действие раздела", "/ved/commercial-offers", "ui/Button.tsx",
    "Загрузка создаёт новый объект. Кнопка в шапке занимает 36 px по высоте. Для перехода по адресу используйте ButtonLink."],
  ["excel", "Действия", "Выгрузка Excel", "/sales/wildberries", "globals.css",
    "На трёх страницах продаж кнопка с подписью стоит справа в шапке товаров. Размер в Edge 129 × 40 px. При ширине до 560 px она переносится под заголовок."],
  ["tasks-dark", "Действия", "Создание задачи среди вкладок", "/tasks", "tasks/Workspace.tsx",
    "Вкладки задают выборку, создание задачи стоит отдельно справа. Зелёная кнопка высотой 40 px относится к разделу задач. Для новой страницы начните с общей кнопки.", true],
  ["actions-dark", "Действия", "Действия над строкой", "/ved/orders", "ved/ArchiveOrder.tsx",
    "Открытие и архивация относятся к конкретному заказу. Обе цели доступны в последнем столбце. Оставьте запас высоты под вторую строку."],
  ["tools-dark", "Действия", "Служебные иконки и уведомления", "/ved/orders", "HomeHeaderActions.tsx",
    "В верхней панели место под значок 38 × 38 px. Счётчик не должен закрывать соседнюю цель. Задайте доступное имя и добавляйте подсказку только для дополнительного смысла."],
  ["table", "Каркас", "Раскрытие и заголовки столбцов", "/ved/orders", "WorkspaceCollapsiblePanel.tsx",
    "Плашка ВЭД 72 px, плитка значка 42 px. Шапка таблицы 36 px, шрифт 12/16. Оставляйте место под переносы. Таблица шириной от 1220 px прокручивается внутри панели.", true],
  ["nav", "Каркас", "Путь в верхней панели", "/ved/orders", "ui/Breadcrumbs.tsx",
    "Текущий раздел выделен текстовым акцентом. Путь создаёт WorkspaceShell. На самой странице достаточно одного H1."],
  ["menu", "Каркас", "Раздел и подраздел", "/ved/orders", "WorkspaceShell.tsx",
    "Раскрытое меню занимает 264 px, свёрнутое 64 px. Отступ показывает вложенность. До 800 px включительно меню выдвижное."],
  ["search", "Окна", "Поиск по разделам", "/ved/orders", "ui/WorkspaceSearch.tsx",
    "Окно 560 px. Фокус сразу в поле поиска. Подпись справа помогает различить одноимённые пункты. Escape возвращает фокус к лупе."],
  ["drop-dark", "Окна", "Выбор и перетаскивание файла", "/ved/commercial-offers", "ved/commercial-offers/VedOfferUploadDialog.tsx",
    "Одна зона для двух способов выбора. Форматы и ограничения рядом с действием. Ширина окна 620 px и зелёный акцент специфичны для загрузки КП."]
];

const widths = [
  [1920, "ved-1920", "Четыре карточки. Последняя колонка доступна без прокрутки.", "Тёмная"],
  [1366, "orders", "Четыре карточки. Широкая таблица прокручивается внутри секции."],
  [1050, "ved-1050", "Два столбца. Слева остаётся раскрытое меню.", "Тёмная"],
  [650, "ved-650", "Два столбца. Навигация выдвижная, счётчик переносится вниз.", "Светлая"],
  [390, "ved-390", "Один столбец. У страницы сохраняются боковые поля 16 px.", "Светлая"]
];

const swatches = [
  ["Фон", "page"], ["Оболочка", "chrome"], ["Поверхность", "surface"],
  ["Граница", "border"], ["Текст", "text"], ["Подпись", "muted"],
  ["Основная кнопка", "primary"], ["Текст кнопки", "primary-text"],
  ["Акцент", "accent"], ["Выделение", "selection"]
];
const pairName = (id) => id + "-" + currentTheme();
const themeName = () => currentTheme() === "dark" ? "Тёмная" : "Светлая";
let selectedGroup = "Все";
let width = 1050;

function buttons(target, values, selected, onChange) {
  const elements = values.map((value) => {
    const button = make("button", String(value));
    button.setAttribute("aria-pressed", String(value === selected));
    button.onclick = () => {
      for (const item of elements) item.setAttribute("aria-pressed", String(item === button));
      onChange(value);
    };
    return button;
  });
  $(target).replaceChildren(...elements);
}

function renderCards() {
  const word = $("#query").value.toLocaleLowerCase("ru").trim();
  const visible = examples.filter(([id, group, title, route, source, note]) =>
    (selectedGroup === "Все" || group === selectedGroup) &&
    [id, group, title, route, source, note].join(" ").toLocaleLowerCase("ru").includes(word));
  $("#results").textContent = visible.length
    ? "Образцов " + visible.length + " из " + examples.length + ". Нажмите на снимок, чтобы увеличить его."
    : "Совпадений нет. Выберите «Все» или измените запрос.";
  $("#cards").replaceChildren(...visible.map(([id, , title, route, source, note, wide]) => {
    const article = make("article", "", wide ? "wide" : "");
    const frame = make("button", "", "zoom");
    const image = make("img");
    const oneTheme = id.endsWith("-dark");
    image.src = file(oneTheme ? id : pairName(id));
    image.alt = title;
    frame.setAttribute("aria-label", "Увеличить снимок · " + title);
    frame.append(image);
    const info = make("div", "", "info");
    const links = make("div", "", "meta");
    const page = make("a", "ПАНДА ↗");
    page.href = "https://mpvm.gctitan.net" + route;
    const code = make("a", source.split("/").pop());
    code.href = "../../app/" + source;
    links.append(make("span", oneTheme ? "Тёмный снимок" : themeName() + " тема"), page, code);
    info.append(make("h3", title), make("p", note), links);
    article.append(frame, info);
    return article;
  }));
}

function showWidth() {
  const [value, image, note, theme] = widths.find(([w]) => w === width);
  $("#responsive").src = file(theme ? image : pairName(image));
  $("#responsive").alt = "Заказы ВЭД · " + value + " px";
  $("#layoutNote").textContent = (theme || themeName()) + " тема · " + value + " px · " + note;
}

function applyTheme(mode) {
  root.dataset.theme = mode;
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  $("[data-pair] img").src = file(pairName($("[data-pair]").dataset.pair));
  const styles = getComputedStyle(root);
  $("#colors").replaceChildren(...swatches.map(([label, name]) => {
    const hex = styles.getPropertyValue("--" + name).trim();
    const block = make("div", label, "swatch");
    block.style.setProperty("--sample", hex);
    block.append(make("code", hex), make("code", "--ui-theme-" + name));
    return block;
  }));
  showWidth();
  renderCards();
}

buttons("#groups", ["Все", ...new Set(examples.map((row) => row[1]))], selectedGroup,
  (value) => { selectedGroup = value; renderCards(); });
buttons("#sizes", widths.map((item) => item[0]), width, (value) => { width = value; showWidth(); });
$("#query").oninput = renderCards;
for (const button of document.querySelectorAll("[data-mode]")) {
  button.onclick = () => applyTheme(button.dataset.mode);
}
applyTheme(currentTheme());

const modal = $("dialog");
document.addEventListener("click", (event) => {
  const image = event.target.closest(".zoom")?.querySelector("img");
  if (!image) return;
  $("#caption").textContent = image.alt;
  $("#original").alt = image.alt;
  $("#original").src = image.src;
  modal.showModal();
  $(".full").scrollTo(0, 0);
});
$("#close").onclick = () => modal.close();
modal.onclick = (event) => { if (event.target === modal) modal.close(); };

const sections = Array.from(document.querySelectorAll("section"));
function locate() {
  const last = root.scrollHeight - window.innerHeight - window.scrollY < 3;
  const current = last ? sections.at(-1) :
    sections.filter((el) => el.getBoundingClientRect().top <= 100).at(-1) || sections[0];
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === "#" + current.id) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("scroll", locate, { passive: true });
locate();

// Сравнение полностью локальное. Разные размеры не растягиваются.
const before = $("#before"), after = $("#after"), slider = $("#split"), pixels = $("#pixels");
const bottom = $("#under"), topLayer = $("#over");
let version = 0, result = null;
function clearViewer(message) {
  version++;
  result = null;
  $("#viewer").hidden = true;
  bottom.width = topLayer.width = 0;
  slider.value = 50;
  pixels.checked = false;
  pixels.disabled = false;
  $("#status").textContent = message;
}

function slide() {
  const percent = slider.value + "%";
  topLayer.style.clipPath = "inset(0 " + (100 - Number(slider.value)) + "% 0 0)";
  $("#cursor").style.left = percent;
}

function draw() {
  if (!result) return;
  const {b, diff, summary} = result;
  const ctx = bottom.getContext("2d");
  ctx.clearRect(0, 0, bottom.width, bottom.height);
  if (pixels.checked) ctx.putImageData(diff, 0, 0);
  else ctx.drawImage(b, 0, 0);
  topLayer.style.display = pixels.checked ? "none" : "block";
  $("#cursor").hidden = pixels.checked;
  slider.disabled = pixels.checked;
  $("#status").textContent = summary;
  slide();
}

async function compare(sources, demo = false) {
  clearViewer("Сравниваю снимки…");
  const request = version;
  const urls = [];
  try {
    const [a,b] = await Promise.all(sources.map(async (source) => {
      const image = new Image();
      if (typeof source === "string") image.src = source;
      else {
        if (!["image/png", "image/jpeg", "image/webp"].includes(source.type)) throw Error();
        const url = URL.createObjectURL(source);
        urls.push(url);
        image.src = url;
      }
      await image.decode();
      return image;
    }));
    if (request !== version) return;
    const w = a.naturalWidth, h = a.naturalHeight;
    const frame = (image, canvas) => ({
      width:image.naturalWidth, height:image.naturalHeight,
      read() {
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext("2d", {willReadFrequently:true});
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, w, h);
      }
    });
    try {
      const {error, count, diff} = compareFrames(frame(a, topLayer), frame(b, bottom));
      if (error) return clearViewer(error);
      const summary = (demo ? "Демонстрация смены темы · " : "") + w + " × " + h +
        " px · различаются " + count.toLocaleString("ru") + " пикс. (" +
        (count*100/(w*h)).toLocaleString("ru",{maximumFractionDigits:2}) + " %).";
      result = {b, diff, summary};
    } catch (error) {
      // Edge may allow display but disallow reading neighbouring file:// images.
      if (!demo || error.name !== "SecurityError") throw error;
      bottom.width = w;
      bottom.height = h;
      pixels.disabled = true;
      result = {b, summary:"Сравните темы ползунком. Для карты различий выберите два файла вручную."};
    }
    $("#viewer").hidden = false;
    draw();
  } catch {
    if (request === version) clearViewer("Не удалось прочитать изображения. Выберите два локальных файла PNG, JPEG или WebP.");
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
before.onchange = after.onchange = () => {
  if (before.files.length && after.files.length) compare([before.files[0], after.files[0]]);
  else clearViewer("Выберите второй снимок.");
};
$("#reset").onclick = () => {
  before.value = after.value = "";
  clearViewer("Снимки очищены. Можно выбрать другую пару.");
};
$("#demo").onclick = () => {
  before.value = after.value = "";
  compare([file("orders-light"),file("orders-dark")], true);
};
slider.oninput = slide;
pixels.onchange = draw;

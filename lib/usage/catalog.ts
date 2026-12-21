// Stable identifiers are independent of UI titles and public URL aliases.
export const roles = { analyst: "Аналитик", procurement: "Закуп", ved: "ВЭД", category_manager: "КМ", marketing: "Маркетинг", manager: "Руководитель" };
export const markets = { ozon: "Ozon", wildberries: "Wildberries", yandex_market: "Яндекс Маркет" };
export const sources = {
  direct: "Прямой вход", menu: "Меню", scheduler: "Ежедневные выгрузки", submenu: "Планировщик",
  home: "Главная", tasks: "Задачи", link: "Из другого раздела", calculation: "Из расчёта",
  manual: "Вручную", unknown: "Источник неизвестен", system: "Плановая очередь",
};
export const availability = { live: "Доступен", interest: "Заглушка", disabled: "Отключён", unknown: "Требует проверки" };
export type Market = keyof typeof markets | "";
export type Entry = keyof typeof sources;
export type Tool = {
  id: string; name: string; section: string; result: string; targets: string[]; rights: string;
  owner: string; frequency: string; critical: boolean; dependencies: string[];
  state: keyof typeof availability; version: number; pilot: boolean; proof: string;
};
const tools: Tool[] = [];
function group(section: string, owner: string, targets: string[], rights = "workspace") {
  return (id: string, name: string, result: string, options: Partial<Tool> = {}) => {
    tools.push({ id, name, section, result, targets, rights, owner, frequency: "Ежедневно",
      critical: false, dependencies: [], state: "live", version: 1, pilot: false, proof: "Не подключён", ...options });
  };
}
const view = { pilot: true, proof: "Видимый результат в интерфейсе" };
const ledger = { pilot: true, proof: "Первичный журнал", critical: true };
const rare = { frequency: "По мере необходимости" };
const sku = group("Рабочее пространство", "Каталог", []);
sku("home.summary","Сводка на главной","Показаны данные сводки");
sku("sku.list","Список артикулов","Видимый вход в каталог", { ...view, dependencies:["sku.search","sku.filter","sku.preview"] });
sku("sku.search","Поиск артикула","После ввода показана выдача", { ...view, dependencies:["sku.preview"] });
sku("sku.filter","Фильтры товаров","Таблица обновлена после выбора",view);
sku("sku.preview","Карточка товара","Открыта загруженная карточка",{ ...view,dependencies:["sku.status"] });
sku("sku.status","Статусы товаров","Сохранён статус или признак",{ ...ledger,proof:"Ответ сервера после записи" });
sku("sku.new","Новые позиции ВЭД","Открыты данные новых позиций для проверки",view);
sku("manager.summary","Руководство","Сформирована сводка площадок",{rights:"admin"});
const proc = group("Закуп и склады","Закуп",["procurement"],"procurement");
proc("proc.demand","Расчёт потребности","Создан результат расчёта",{...ledger,dependencies:["proc.transport","proc.draft"]});
proc("proc.transport","План транспорта","Открыты детали загрузки",{...view,dependencies:["proc.draft"]});
proc("proc.draft","Заказ в Китай","Создан уникальный черновик",{...ledger,dependencies:["proc.handoff"]});
proc("proc.handoff","Передача в ВЭД","Заказ передан",{...ledger,dependencies:["ved.accept"]});
proc("proc.reference","Справочник закупа","Показаны препятствия расчёта",{dependencies:["proc.demand"]});
proc("stock.view","Остатки","Показан датированный снимок",{rights:"workspace",targets:[]});
proc("stock.import","Загрузка АВЕДЭКС и ОХ","Записан снимок склада",{dependencies:["stock.view","proc.demand"]});
proc("proc.packaging","Импорт логистики","Приняты данные упаковки",{...rare,dependencies:["proc.transport"]});
const ved = group("ВЭД и аналитика","ВЭД",["ved"],"ved");
ved("ved.accept","Очередь ВЭД","Заказ принят в работу",{...ledger,dependencies:["ved.order"]});
ved("ved.order","Карточка заказа","Открыт заказ или изменён этап");
ved("ved.offer","Коммерческие предложения","Распознаны позиции",{dependencies:["ved.cost"]});
ved("ved.registry","Реестр товаров и расчётов","Открыт результат по товару",{dependencies:["ved.cost"]});
ved("ved.cost","Калькулятор ВЭД","Получена себестоимость");
ved("ved.docs","Документы","Интерес к разделу",{state:"interest"});
ved("ved.reference","Справочник","Просмотрена или сохранена редакция",{...rare,dependencies:["ved.cost"]});
const mp = group("Маркетплейсы","Категорийные менеджеры",[]);
mp("unit.scenario","Новые товары","Рассчитан сценарий",{section:"ВЭД и аналитика"});
mp("unit.tariffs","Тарифы","Показаны применимые ставки",{section:"ВЭД и аналитика",dependencies:["unit.scenario"]});
mp("mp.sales","Продажи","Показан отчёт за период");
mp("mp.heatmap","Тепловая карта","Построен график заказов",view);
mp("mp.finance","Финансы","Отчёт готов для просмотра",{rights:"admin",dependencies:["manager.summary"]});
mp("mp.ads","Рекламные данные","Загрузка принята",{dependencies:["mp.finance"]});
mp("mp.keywords","Поисковые запросы","Показана таблица",{state:"unknown"});
mp("ozon.fbo","Поставки Ozon FBO","Расчёт или подтверждение заявки",rare);
mp("wb.fbw","Поставки WB FBW","Завершён доступный этап мастера",rare);
mp("ym.fby","Поставки Яндекса FBY","Подготовлен файл или расчёт",rare);
mp("ozon.price_check","Замер цен Ozon","Получены свежие цены");
mp("mp.repricer_interest","Репрайсер WB и Яндекса","Переход на заглушку",{state:"interest"});
mp("mp.cover_test","Тесты обложек","Запуск или завершение теста",{state:"disabled"});
const team = group("Совместная работа","Рабочее пространство",[]);
team("task.manage","Задачи","Задача создана или изменила этап",{...ledger,proof:"Подтверждённое изменение задачи"});
team("note.manage","Заметки","Сохранена или открыта заметка");
team("chat.core","Мессенджер","Чтение, создание или отправка");
team("chat.action","Действия с сообщениями","Действие подтверждено");
team("chat.media","Вложения и голосовые","Передача или открытие материала");
team("chat.share","Поделиться в чате","Отправка подтверждена");
team("settings.appearance","Оформление","Показана палитра сайта или фон открытой переписки",{...rare,...view});
team("settings.profile","Профиль и уведомления","Изменение принято",rare);
team("notification.open","Уведомления","Открыт связанный объект");
const admin = group("Администрирование","Администраторы",[],"admin");
admin("admin.overview","Обзор","Открыта сводка");
admin("admin.access","Сотрудники","Изменены права",rare);
admin("admin.connections","Подключения","Проверка связи завершена",rare);
admin("admin.scheduler","Планировщик","Открыта диагностика или принята команда",{...ledger,proof:"Ответ сервера и журнал очереди"});
admin("admin.history","История продаж","Показан календарь или закрыт пропуск",rare);
admin("admin.logs","История логов","Открыта детализация",rare);
admin("admin.usage","Статистика","Просмотр статистики",rare);
export const catalog = tools;
export const byId = new Map(tools.map(t => [t.id,t]));
export function allowed(tool: Tool, role: string, isAdmin: boolean) {
  return tool.rights === "admin" ? isAdmin : isAdmin || !tool.targets.length || tool.targets.includes(role);
}

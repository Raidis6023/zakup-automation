export type Verification = {
  ok: boolean;
  checkedAt: string;
  partial?: boolean;
  checks: {label: string; ok: boolean; status: number | null; message: string}[];
};

type Check = Verification["checks"][number];

function area(label: string): string {
  if (label.includes("Основной ключ")) return "Основной ключ";
  if (label.includes("Финансы и реклама")) return "Финансовый ключ";
  if (label.includes("ID кампании")) return "ID кампании";
  if (label.includes("Чтение статистики")) return "Статистика";
  if (label.includes("Аналитика")) return "Аналитика";
  if (label.includes("Финансы")) return "Финансы";
  if (label.includes("Реклама")) return "Реклама";
  if (label.includes("Поставки")) return "Поставки";
  if (label.includes("методы синхронизации")) return "Синхронизация";
  if (label.includes("кампании") && label.includes("Performance")) return "Реклама";
  return "";
}

function reason(check: Check): string {
  const {status, message} = check;
  if (message.includes("истёк")) return "Срок действия ключа истёк.";
  if (message === "Реквизиты не настроены") return "Не заполнены данные подключения.";
  if (message.includes("Кампания не подтверждена")) return "Проверьте ID магазина и доступ к нему.";
  if (status === 401) return "Ключ не принят. Проверьте или замените его.";
  if (status === 403 || message.includes("доступ к категории")) return "Недостаточно прав. Проверьте разрешения ключа.";
  if (status === 429) return "Слишком много запросов. Повторите позже.";
  if (status !== null && status >= 500) return "Сервис временно недоступен. Повторите позже.";
  if (status === null && message.includes("Сетевой")) return "Нет связи с сервисом. Повторите позже.";
  if (message.includes("формат ответа") || message.includes("Токен не получен")) return "Сервис вернул неожиданный ответ. Повторите позже.";
  return "Сервис отклонил проверку. Проверьте настройки подключения.";
}

export function verificationSummary(value: Verification | undefined) {
  if (!value) return {tone: "neutral", title: "Не проверено", lines: [] as string[]};
  const checks = Array.isArray(value.checks) ? value.checks : [];
  const failures = checks.filter(c => !c.ok);
  if (value.ok && checks.length && !failures.length) {
    return value.partial
      ? {tone: "warning", title: "Новые ключи проверены", lines: ["Для проверки всех доступов нажмите «Проверить все подключения»."]}
      : {tone: "success", title: "Подключение работает", lines: ["Все проверяемые доступы подтверждены."]};
  }
  const grouped = new Map<string, Set<string>>();
  for (const check of failures) {
    // Yandex also reports missing scopes after an unsuccessful token lookup.
    // In that case the failed lookup is the cause, not proven missing permissions.
    if (check.label.endsWith(" / разрешения") && failures.some(other =>
      other.label === check.label.replace(" / разрешения", " / права"))) continue;
    const message = reason(check);
    const areas = grouped.get(message) ?? new Set<string>();
    const name = area(check.label);
    if (name) areas.add(name);
    grouped.set(message, areas);
  }
  const lines = [...grouped].map(([message, areas]) =>
    areas.size ? [...areas].sort().join(", ") + ": " + message : message);
  return {
    tone: checks.some(c => c.ok) ? "warning" : "error",
    title: checks.some(c => c.ok) ? "Не все доступы подтверждены" : "Проверка не пройдена",
    lines: lines.length ? lines : ["Не удалось подтвердить подключение. Повторите проверку."],
  };
}

export function operationError(status: number | null, kind: "load" | "save" | "check", detail?: unknown): string {
  if (status === 401) return "Войдите в систему заново.";
  if (status === 403) return "Недостаточно прав для управления подключениями.";
  if (status === 409) return "Уже выполняется другая проверка. Повторите позже.";
  if (status === 400 && typeof detail === "string" && /^(Проверьте |Введите |ID кампании Яндекс Маркета должен состоять из цифр)/.test(detail)) return detail;
  if (status === 400) return "Проверьте введённые данные.";
  if (kind === "save") return "Не удалось подтвердить сохранение. Обновите страницу и проверьте состояние подключения.";
  return kind === "load" ? "Не удалось загрузить подключения. Обновите страницу." : "Не удалось завершить проверку. Повторите позже.";
}

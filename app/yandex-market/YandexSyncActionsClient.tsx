type Props = {
  initialSyncUpdatedAt: string | null;
  periodDateFrom: string | null;
  periodDateTo: string | null;
};

function formatDateTimeKrasnoyarsk(
  value:
    string
    | null
):
string {

  if (!value) {
    return "—";
  }


  const date =
    new Date(
      value
    );


  if (
    Number.isNaN(
      date.getTime()
    )
  ) {

    return value;

  }


  return new Intl.DateTimeFormat(
    "ru-RU",
    {
      timeZone:
        "Asia/Krasnoyarsk",

      year:
        "numeric",

      month:
        "2-digit",

      day:
        "2-digit",

      hour:
        "2-digit",

      minute:
        "2-digit",

      second:
        "2-digit",
    }
  ).format(
    date
  );

}


function formatPeriodDate(
  value:
    string
    | null
):
string {

  if (!value) {
    return "—";
  }


  const [
    year,
    month,
    day,
  ] =
    value.split(
      "-"
    );


  if (
    !year
    ||
    !month
    ||
    !day
  ) {

    return value;

  }


  return `${day}.${month}.${year}`;

}


function CheckIcon() {

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 12.5l4 4L19 7"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );

}


function ErrorIcon() {

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M7 7l10 10M17 7 7 17"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
    </svg>
  );

}


function ClockIcon() {

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="8"
        stroke="currentColor"
        strokeWidth="1.8"
      />

      <path
        d="M12 7.5V12l3 2"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );

}


function CalendarIcon() {

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M7 3v3M17 3v3M4 9h16"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />

      <rect
        x="4"
        y="5"
        width="16"
        height="15"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.8"
      />
    </svg>
  );

}


// Read-only snapshot: the scheduler owns the daily synchronization.
export default function YandexSyncActionsClient({ initialSyncUpdatedAt, periodDateFrom, periodDateTo }: Props) {
  const confirmed = Boolean(initialSyncUpdatedAt && Number.isFinite(Date.parse(initialSyncUpdatedAt)));
  return (
    <div className="card ym-sync-hero" aria-label="Состояние данных Яндекс Маркета">
      <div className="ym-sync-hero__quarter">
        <div className={`ym-sync-status-card ${confirmed ? "ym-sync-status-card--success" : "ym-sync-status-card--error"}`}>
          <div className="ym-sync-status-card__icon">{confirmed ? <CheckIcon /> : <ErrorIcon />}</div>
          <div className="ym-sync-status-card__content">
            <div className="ym-sync-status-card__title">{confirmed ? "Синхронизация завершена" : "Нужно проверить данные"}</div>
            <div className="ym-sync-status-card__hint">{confirmed ? "Последнее успешное обновление подтверждено" : "Нет подтверждённой успешной синхронизации"}</div>
          </div>
        </div>
      </div>
      <div className="ym-sync-hero__quarter ym-sync-hero__quarter--border">
        <div className="ym-sync-fact">
          <div className="ym-sync-fact__icon"><ClockIcon /></div>
          <div className="ym-sync-fact__content">
            <div className="ym-sync-fact__label">Последняя синхронизация</div>
            <div className="ym-sync-fact__value">{formatDateTimeKrasnoyarsk(initialSyncUpdatedAt)}</div>
            <div className="ym-sync-fact__hint">Красноярское время</div>
          </div>
        </div>
      </div>
      <div className="ym-sync-hero__quarter ym-sync-hero__quarter--border">
        <div className="ym-sync-fact">
          <div className="ym-sync-fact__icon"><CalendarIcon /></div>
          <div className="ym-sync-fact__content">
            <div className="ym-sync-fact__label">Период продаж</div>
            <div className="ym-sync-fact__value">{formatPeriodDate(periodDateFrom)} – {formatPeriodDate(periodDateTo)}</div>
            <div className="ym-sync-fact__hint">Скользящие 28 дней</div>
          </div>
        </div>
      </div>
    </div>
  );
}

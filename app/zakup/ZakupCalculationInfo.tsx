import ButtonLink from "../ui/ButtonLink";
import "../ui/info-disclosure.css";

export default function ZakupCalculationInfo() {
  return (
    <details className="zakup-calc-info">
      <summary className="zakup-calc-info-trigger"
        aria-label="Справка о расчёте потребности и транспорта">i</summary>
      <div className="zakup-calc-info-panel">
        <strong className="zakup-calc-info-heading">Как считается закупка</strong>
        <dl>
          <div><dt>Продажи</dt><dd>Медиана четырёх недель. Поправка ±10% при устойчивом тренде</dd></div>
          <div><dt>Контейнер</dt><dd>40 дней производство + 40 доставка + 10 буфер. Покрытие после прихода 90 дней</dd></div>
          <div><dt>Фура</dt><dd>40 дней производство + 30 доставка + 10 буфер. Покрытие после прихода 80 дней</dd></div>
          <div><dt>Закуп</dt><dd>Подготовка за 14 календарных дней до крайнего срока</dd></div>
          <div><dt>ВЭД</dt><dd>Будущие приходы считаются с даты передачи заказа. Физический остаток обновляет выгрузка 1С</dd></div>
          <div><dt>Короба</dt><dd>Округляем до целого короба. Автоподбор до 20 т. Контейнер вручную до 22 т. Для загрузки нужен вес короба.</dd></div>
          <div><dt>Сезонность</dt><dd>Товары с признаком «Сезонный» исключаются из автоматического расчёта.</dd></div>
          <div><dt>Загрузка</dt><dd>Предлагаем от вместимости минус 10 м³. Цель от вместимости минус 1,5 м³ до полной</dd></div>
        </dl>
        <ButtonLink href="/zakup/reference?tab=rules" variant="secondary" fullWidth className="zakup-rules-button">
          Открыть правила расчёта
        </ButtonLink>
      </div>
    </details>
  );
}

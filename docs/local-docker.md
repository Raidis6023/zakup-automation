# Локальный Docker: единый запуск ПАНДЫ

Это **отдельная локальная конфигурация**, не замена действующему Vercel/Supabase и не автоматическая миграция данных. Используется официальный self-hosted Supabase, закреплённый в `infra/supabase/prepare.sh`, Next.js и локальный Caddy-прокси.

## Требования и первая инициализация

Linux с Docker Engine, Docker Compose **2.24.4+**, Git, OpenSSL, Bash, util-linux (`flock`) и свободным местом для образов/БД. Для генерации новых Auth-ключей нужен Node.js >=16 на хосте **либо** доступный Docker daemon.

**Одна команда для первого и последующих запусков** из корня проекта:

```bash
bash infra/local/start.sh
```

При первой установке скрипт однократно создаёт секреты и конфигурацию, затем выполняет `docker compose up -d --build --wait`. На следующих запусках использует существующие ключи без перегенерации. Если обнаружена частичная инициализация, недоступен Docker, изменены права на секреты или включён планировщик, он останавливается, не перезаписывая данные. Это удобная оболочка над стандартным Compose, а не отдельный менеджер контейнеров.

Для отдельной проверки конфигурации без запуска контейнеров:

```bash
bash infra/local/start.sh --check
```

Можно использовать и прямой Docker Compose, если первоначальная инициализация уже завершена:

```bash
docker compose -f compose.local.yaml --env-file .env.docker up -d --build --wait
docker compose -f compose.local.yaml --env-file .env.docker ps
```

Страница входа: http://localhost:8080/login. Запросы браузера к `/auth/v1`, `/rest/v1`, `/storage/v1`, `/realtime/v1` и `/functions/v1` проксируются внутри Docker; Supabase Studio наружу не публикуется. Прямые порты Supabase и Next.js остаются на loopback. Scheduler **не запускается**: запускать задания на свежей или тестовой базе нельзя.

Для штатной инициализации PostgreSQL SQL-файлы поставки должны быть доступны внутренним пользователям контейнеров; ключи и `.env` при этом остаются закрытыми. Healthcheck БД ожидает назначения паролей служебным ролям.

`init.sh` (вручную или через `start.sh`) запускается **один раз** и отказывает в перезаписи существующих `.env.docker`, `.panda-local/supabase` или `.panda-local/secrets`. Он получает официальные файлы Supabase, создаёт новые ключи и закрытые конфигурационные файлы, выключает открытую регистрацию и подключает общую сеть `panda_shared`. Изменения секретов нельзя делать повторным запуском инициализатора, иначе существующие сессии и зашифрованные данные могут стать недоступными.

## Важно: пустой Supabase ≠ рабочие бизнес-данные

Первый запуск создаёт **инфраструктуру**, но не может из воздуха создать существующую бизнес-схему, пользователей и фотографии. Исходные SQL-миграции в `supabase/migrations` инкрементальные и не являются подтверждённым полным baseline. До авторизации и проверки бизнес-модулей необходима отдельная защищённая процедура восстановления baseline/данных по `docs/migration/real-restore-gate.md`. Не направляйте тестовые задачи на производственные API и не включайте планировщик до cutover. Запуск `docker compose up` **не** восстанавливает и не удаляет БД.

## Рендеринг страниц с данными Supabase

Служебные ключи Supabase доступны только запущенному серверу Next.js через Docker secrets и entrypoint, а не во время `npm run build`. Страницы `/orders`, `/ved`, `/zakup` и `/sku-list` явно используют `export const dynamic = "force-dynamic"`. Даже маршрут-алиас `/orders` объявляет настройку самостоятельно: реэкспорт компонента не переносит конфигурацию сегмента.

После обновления проверять, что этих четырёх путей нет в `/app/.next/prerender-manifest.json` (поле `routes` контейнера `panda-web`). Затем проверить загрузку заказов, закупа, артикулов с авторизованным пользователем и недоступность защищённых страниц без сессии. Не добавлять служебный ключ в Docker build args или `NEXT_PUBLIC_*` для исправления рендеринга.

## Повторные действия

```bash
docker compose -f compose.local.yaml --env-file .env.docker up -d --build
docker compose -f compose.local.yaml --env-file .env.docker logs -f panda-web
docker compose -f compose.local.yaml --env-file .env.docker down
```

**Не применяйте `down -v` или `reset.sh` к данным, которые нужно сохранить.** Образы обновляются через сборку, данные PostgreSQL/Storage находятся в игнорируемом каталоге `.panda-local/supabase/volumes`, служебные Docker volumes и ключи — отдельно. Существующие файлы `.panda-local` и `.env.docker` никогда не коммитятся.

## Доступ с другого компьютера

По умолчанию HTTP открыт только на `127.0.0.1:8080`; это безопасно для тестов через SSH-туннель. Для сервера в LAN/интернете не открывайте без TLS адрес `0.0.0.0:8080` с авторизацией и токенами. Настройте HTTPS reverse-proxy на сервере и укажите при **первой** инициализации `PANDA_PUBLIC_ORIGIN=https://имя-домена`. Публичный URL встраивается в образ Next.js при сборке, а Supabase Auth использует его для обратных ссылок; изменение адреса после инициализации требует согласованного редактирования обоих env-файлов и пересборки. Прокси должен направлять эти же разрешённые пути к локальному Caddy, не открывая Studio и порты БД.

## HTTPS внутри локальной сети офиса

Офисный адрес Panda: **`https://mpvm.gctitan.net/login`**, внутренний DNS `mpvm.gctitan.net` должен возвращать **`10.24.13.231`** (сетевой интерфейс `ens18` сервера `mpvm`). Сервис `compose.lan.yaml` публикует только TCP 443 на этом частном IP, подключается к существующему Docker-сегменту Panda и **не** создаёт другую базу, не запускает scheduler и не открывает приложение в интернет. `compose.public.yaml` не использовать.

Домен `gctitan.net` рассматривается как **внутренний**: Certbot/Let's Encrypt не сможет выпустить общедоверенный сертификат, если компания не управляет публично проверяемой DNS-зоной. Поэтому применяется `tls internal` от Caddy. Уже работающий корневой CA в постоянном volume `panda_lan_certs` продолжает выпускать сертификаты и для имени `mpvm.gctitan.net`, и для старого адреса `10.24.13.231`. IP оставлен как временный резервный адрес на период переключения; `default_sni {$PANDA_LAN_IP}` сохраняет совместимость с запросами по IP без SNI.

### Предварительные проверки без изменений

1. Зафиксировать DHCP-резервацию `10.24.13.231` за сервером. Сисадмин должен подтвердить отсутствие внешнего NAT/проброса 443 и настроить firewall на доступ только из **нужных офисных подсетей**. Рабочие станции могут находиться в `10.24.12.0/24`, поэтому нельзя ограничиваться только `10.24.13.0/24`.
2. Убедиться, что на внутреннем DNS есть A-запись `mpvm.gctitan.net → 10.24.13.231`, а на Windows-компьютере сотрудника команда `Resolve-DnsName mpvm.gctitan.net -Type A` возвращает этот адрес. Не распространять обходные `hosts`-файлы на все компьютеры.
3. На сервере проверить DNS и конфигурацию, **не трогая данные**:

   ```bash
   cd /mpvmproj
   export PANDA_LAN_IP=10.24.13.231
   bash infra/lan/check.sh --network
   getent ahostsv4 mpvm.gctitan.net
   node scripts/lan-https-regression.test.cjs
   sudo env PANDA_LAN_IP="$PANDA_LAN_IP" docker compose -f compose.lan.yaml --profile lan config --quiet
   ```

### Сначала включить HTTPS на имени

Изменённый `infra/lan/Caddyfile` обслуживает **оба адреса в одном маршруте**. Применить только LAN-прокси, не перезапуская PostgreSQL и Next.js:

```bash
sudo env PANDA_LAN_IP="$PANDA_LAN_IP" docker compose -f compose.lan.yaml --profile lan up -d --force-recreate --no-deps panda-lan
sudo env PANDA_LAN_IP="$PANDA_LAN_IP" docker compose -f compose.lan.yaml --profile lan logs --tail=30 panda-lan
curl --noproxy '*' --cacert /tmp/panda-lan-root.crt -I https://mpvm.gctitan.net/login
curl --noproxy '*' --cacert /tmp/panda-lan-root.crt -I https://10.24.13.231/login
```

Ожидать HTTP 200 на обоих адресах. Если имя не разрешается или Caddy не выдаёт сертификат, **не менять URL приложения**. Для диагностики: `sudo env PANDA_LAN_IP="$PANDA_LAN_IP" docker compose -f compose.lan.yaml --profile lan logs --tail=100 panda-lan`.

### Перевести существующую Panda на hostname

Поскольку исходная установка уже используется, **не запускать `init.sh`, не перегенерировать ключи, не удалять volumes**. Перед правкой сохранить защищённые резервные копии двух env-файлов вне Git. Изменить **только**:

| Файл | Ключ | Новое значение |
| --- | --- | --- |
| `.env.docker` | `NEXT_PUBLIC_SUPABASE_URL` | `https://mpvm.gctitan.net` |
| `.panda-local/supabase/.env` | `SUPABASE_PUBLIC_URL` | `https://mpvm.gctitan.net` |
| `.panda-local/supabase/.env` | `API_EXTERNAL_URL` | `https://mpvm.gctitan.net/auth/v1` |
| `.panda-local/supabase/.env` | `SITE_URL` | `https://mpvm.gctitan.net` |

Все остальные секреты и `SCHEDULER_ENABLED=false`, `DISABLE_SIGNUP=true` сохранять без изменений. У обоих файлов должны остаться права `0600`. Также проверить разрешённые URL возврата Supabase Auth. Переключение origin может потребовать повторного входа пользователей.

Перед применением:

```bash
sudo -u mymyka -H env PANDA_LAN_IP="$PANDA_LAN_IP" bash infra/lan/check.sh --ready
sudo docker compose -f compose.local.yaml --env-file .env.docker config --quiet
```

Обновление собранного client-side URL и контейнеров, читающих URL Supabase:

```bash
sudo docker compose -f compose.local.yaml --env-file .env.docker up -d --build --wait
curl --noproxy '*' --cacert /tmp/panda-lan-root.crt -I https://mpvm.gctitan.net/login
```

При ошибке использовать созданные заранее резервные копии двух env-файлов, затем пересоздать контейнеры с прежним URL (`https://10.24.13.231`) через тот же Compose. IP остаётся доступным в Caddy как fallback. Не применять `down -v`.

### Сертификаты и сотрудники

Корневой сертификат Caddy находится по пути `/data/caddy/pki/authorities/local/root.crt` внутри `panda-lan`; только **публичный** `root.crt` разрешено раздавать сотрудникам. Приватный ключ CA в `panda_lan_certs` защищать и резервировать; не экспортировать на рабочие станции. Проверять SHA-256 отпечаток по доверенному каналу до установки. Уже импортированный в Windows сертификат этого же CA остаётся действительным для нового домена. На остальных компьютерах предпочтительно централизованное развёртывание доверия через Group Policy / доменную PKI, если доступна. Корневой сертификат не должен заменяться при обычных обновлениях Caddy.

После запуска проверить `https://mpvm.gctitan.net/login` с клиентской Windows-машины без SSH: отсутствие TLS-ошибок, вход, загрузку данных и Storage. Разрешение DNS и маршрутизация должны работать из всех офисных VLAN. Порт 8080 оставлять на loopback, публичные compose и фоновые задания не запускать.

Для остановки только LAN-прокси: `sudo env PANDA_LAN_IP="$PANDA_LAN_IP" docker compose -f compose.lan.yaml --profile lan stop panda-lan`.

## Публичный HTTPS-приёмник (подготовлен, по умолчанию выключен)

Локальный HTTP на `127.0.0.1:8080` остаётся закрытым от интернета. Для будущего прямого доступа без VPN подготовлен **отдельный** Compose-проект `compose.public.yaml` с Caddy, который подключается к приватной сети `panda_shared` и направляет разрешённые API Supabase напрямую в `supabase-gateway:8000`, а страницы и API Panda — в `panda-web:3000`. Это исключает двойное проксирование с потенциальной потерей исходного HTTPS в `X-Forwarded-Proto`. Локальный тестовый прокси `panda-proxy:8080` не меняется. Публичный HTTPS-сервис не запускается через `infra/local/start.sh`, так как находится в профиле `public`. Публикуются только TCP 80/443; PostgreSQL, Studio, Next.js и внутренний Supabase наружу не выводятся. Содержимое `/data` и `/config` Caddy хранится в постоянных Docker volumes для сертификатов и их продления.

**До запуска:** нужен реальный DNS-домен, ведущий на публичный IP, доступность входящих TCP 80/443 (в том числе правила маршрутизатора/NAT), отсутствие занятых 80/443 на сервере, настроенные внешние резервные копии, подтверждённая политика firewall. Для публичного IP без домена эта конкретная конфигурация не предназначена. Указывать несуществующее имя и открывать порт 8080 на `0.0.0.0` запрещается.

Для **существующей** установки сначала согласованно поменять только публичные URL (не перегенерировать ключи, не перезапускать инициализацию):

- `.env.docker`: `NEXT_PUBLIC_SUPABASE_URL=https://ВАШ-ДОМЕН`.
- `.panda-local/supabase/.env`: `SUPABASE_PUBLIC_URL=https://ВАШ-ДОМЕН`, `API_EXTERNAL_URL=https://ВАШ-ДОМЕН/auth/v1`, `SITE_URL=https://ВАШ-ДОМЕН`; проверить прочие разрешённые URL возврата Auth.
- Пересобрать `panda-web` с обновлённым `NEXT_PUBLIC_SUPABASE_URL` и пересоздать компоненты, получающие URL из env. Не заменять базу, тома или секреты.

После готовности DNS/TLS, резервирования и URLs, **только по отдельной команде оператора**, в корне проекта:

```bash
export PANDA_DOMAIN=ВАШ-ДОМЕН
docker compose -f compose.public.yaml --profile public config --quiet
docker compose -f compose.public.yaml --profile public up -d
```

Публичный сертификат Caddy получает и продлевает автоматически для доступного DNS-имени (официальная документация: https://caddyserver.com/docs/automatic-https). Если установлен собственный Nginx/другой HTTPS-приёмник, **не** запускать второй Caddy на тех же портах. Для остановки только публичного входа, не трогая PostgreSQL и локальную Панду: `docker compose -f compose.public.yaml --profile public stop panda-https`. Никогда не применять `down -v`.

Перед переключением пользователей проверить сертификат, вход и возврат Auth, приватный Storage, ограничения ролей и доступ через внешнюю сеть; затем отдельно согласовать остановку облачных записей и финальную дельту. **Подготовка файлов не означает, что публичный доступ уже включён.**

## Проверка после запуска

```bash
docker compose -f compose.local.yaml --env-file .env.docker config --quiet
docker compose -f compose.local.yaml --env-file .env.docker ps
curl -fsSI http://127.0.0.1:8080/login
# Только чтение структуры локальной БД. Для пустого Supabase код выхода 78.
bash infra/local/check-business-schema.sh
```

HTTP 200/3xx страницы входа означает только запуск Next.js и прокси, **не** проверку Auth, RLS, Storage, Vault, миграции, фоновых задач или восстановления данных. Для настоящего переноса следуйте отдельным сценариям и контрольным спискам в `docs/migration/`.

## Проверка бизнес-схемы и сохранности данных

Команда `bash infra/local/check-business-schema.sh` только читает агрегаты PostgreSQL: число таблиц, RLS, наличие нескольких критических таблиц, число пользователей Auth и Storage buckets. **На новой пустой установке она специально возвращает код 78**: это защита от ложного заявления о готовности ПАНДЫ после `docker compose up`. Она не создаёт таблиц, не импортирует миграции, не удаляет пользователей и не выводит значения секретов.

После согласованного защищённого импорта полного baseline можно дополнительно указать `PANDA_EXPECT_PUBLIC_TABLES=<актуальное_число>` по свежей инвентаризации источника. Проверка структуры — **не** доказательство совпадения схем, разрешений или данных: отдельно сравниваются отпечатки `infra/migration/schema-fingerprint.sql`, сотрудники, роли, три приватных хранилища и бизнес-функции. Нельзя использовать число 123 из снимка 19 ноября как постоянную норму.

В GitHub Actions применяется только синтетическая база: создаются тестовый пользователь и приватный PNG-файл, выполняется `docker compose stop`, затем `up -d --wait` **без удаления volumes**, и проверяются вход пользователя, байты файла, подписанная ссылка и запрет публичного чтения. Это подтверждает сохранность данных на тесте при остановке/перезапуске; не является полной проверкой backup/restore действующего сервера.

**Нельзя** получать реальный `schema.sql` или `data.sql` в GitHub Actions. Полный baseline существует только как защищённый экспорт исходного Supabase, который должен восстанавливаться на отдельном сервере по `docs/migration/real-restore-gate.md` с явным контролем цели и остановленными заданиями.

## Защищённый импорт полного baseline

Экспорт Supabase CLI (`roles.sql`, `schema.sql`, `data.sql`) с реальными записями должен оставаться вне GitHub: подготовьте на отдельном сервере root-каталог 0700 и три root-файла 0600. Импорт выполняется отдельно, **не при каждом `docker compose up`**, через `infra/migration/restore-platform-test.sh` по инструкции `docs/migration/real-restore-gate.md` и только после согласования тестовой цели. Внутри одной транзакции проверяется, что цель пустая, и соответствие результата счётчикам источника до COMMIT. Это не заменяет перенос Storage через S3, безопасное повторное создание Vault-секретов и полное тестирование бизнес-сценариев.

### Временный прямой доступ к PostgreSQL для восстановления

Обычная команда `docker compose up` **не запускает** профиль `restore` и не публикует PostgreSQL напрямую. Порт `127.0.0.1:5432` в поставке Supabase относится к Supavisor; **не используйте его для восстановления полного SQL**. На время разрешённого импорта запустите мост:

```bash
docker compose -f compose.local.yaml --env-file .env.docker --profile restore up -d panda-db-tunnel
# Далее: защищённый импорт по docs/migration/real-restore-gate.md
# В закрытом PGSERVICEFILE укажите host=127.0.0.1, port=15432.
docker compose -f compose.local.yaml --env-file .env.docker --profile restore stop panda-db-tunnel
docker compose -f compose.local.yaml --env-file .env.docker --profile restore rm -f panda-db-tunnel
```

Мост только пересылает TCP в контейнер `db:5432`; PostgreSQL по-прежнему проверяет пароль. Храните `PGSERVICEFILE` и `passfile` вне репозитория с правами 0600. Не оставляйте этот профиль включённым после импорта, не открывайте его порт в LAN и не используйте `down -v` ради остановки моста.

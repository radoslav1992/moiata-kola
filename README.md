# По номер — ponomer.com

Един сайт, в който всеки български шофьор проверява всичко за колата си —
**винетка, глоби, ГТП и Гражданска отговорност** — по регистрационен номер, и получава
имейл, преди да му изтече срок.

## Стек

- **Astro 6** — статични страници + on-demand API маршрути 
- **Tailwind CSS 4** (PostCSS плъгин) — дизайн системата живее в `src/styles/global.css`
- **Шрифтове:** Sofia Sans (текст) + Sofia Sans Condensed (`font-road`: заглавия, табела, срокове)
- **D1 + Cloudflare Email Service** — профили, коли, срокове и писма (виж „Напомняния“)
- **Продукционна цел: Cloudflare Workers** (виж „Деплой“ по-долу)

## Команди

```sh
npm install
npm run dev        # http://localhost:4321
npm run build      # производствен build в dist/
node dist/server/entry.mjs   # стартиране на Node build-а
npm run check      # astro check (типове)
npm test           # тестове: SEO и страници върху dist/ (след build), профили и напомняния върху локална D1
npm run check:worker   # маршрутите на worker-а срещу работещ `npx wrangler dev`
```

## Деплой на Cloudflare Workers

Конфигурацията е в `wrangler.jsonc` (адаптерът на Astro я допълва при build с assets
binding-а; входната точка е `src/worker.ts` — Astro плюс cron handler-а за напомнянията). В Cloudflare → Workers → *Create* → свържете GitHub репото и задайте:

| Настройка | Стойност |
|---|---|
| Build command | `npm run build:cloudflare` (или `npm run build` — в Workers Builds адаптерът се познава автоматично по `WORKERS_CI`) |
| Deploy command | `npx wrangler deploy` |

Как работи: build-ът с Cloudflare адаптера записва `.wrangler/deploy/config.json`,
който сочи към генерирания пълен wrangler конфиг в `dist/` — и `wrangler deploy` /
`wrangler versions upload` го следват автоматично. Грешките „Missing entry-point“ или
„entry-point @astrojs/cloudflare/entrypoints/server was not found“ значат едно и също:
деплой стъпката е тръгнала след build за Node адаптера (без worker output).

Локален деплой от машина: `npm run build:cloudflare && npx wrangler deploy`.

Бележки:
- Сесиите на Astro не се ползват (`session: null` драйвер; входът е в D1) → не е нужен SESSION KV namespace;
- `imageService: "compile"` → не е нужен IMAGES binding;
- Cloudflare build-ът изисква изходяща мрежа (workerd тегли конфигурация от Cloudflare),
  затова в офлайн среди се ползва `npm run build` (Node адаптер).

### KV кеш на проверките (препоръчително в продукция)

Без binding кешът е in-memory (per-isolate — почти безполезен на Workers). За истински кеш:

```sh
npx wrangler kv namespace create CHECK_CACHE
```

и разкоментирайте `kv_namespaces` в `wrangler.jsonc` с върнатото id. Кодът го засича сам
(`src/lib/checks/cache.ts`); кешират се само успешни резултати, TTL 120 s.

### Статистика на проверките (Workers Analytics Engine)

Два слоя с различни архитектури — само вторият докосва Worker-а:

1. **МВР данни** (възраст на автопарка, марки, горива) — изцяло build-time
   и вече реализиран: месечният zip от data.egov.bg стои в `data/mvr-raw/`
   (ГГГГ-ММ.zip), `npm run stats:build` го нормализира до компактни JSON-и
   в `src/data/statistika/`, а страницата `/statistika` се рендерира от тях
   при build. Суровите CSV-та не влизат в bundle-а. Месечният workflow
   `.github/workflows/statistika.yml` опитва автоматично сваляне (URL в
   repo variable `MVR_STATS_URL`) и отваря PR; при блокиран достъп отваря
   issue за 2-минутната ръчна стъпка. Бележка: файлове 12–21 от архива
   броят всички издадени СРМПС (вкл. препродажби) — не ги ползваме.
   Този слой нарочно НЕ влиза в runtime.
2. **Собствени данни от проверките** — Worker-ът пише по един fire-and-forget
   ред след всяка завършена проверка в Analytics Engine (binding `CHECK_STATS`,
   dataset `check_stats`): вид, изход (valid/invalid/expiring/upstream-error),
   държава. Ден идва от timestamp-а на AE. **Не се записват номера, hash-ове,
   IP или каквото и да е per-vehicle** — виж `src/lib/checks/stats.ts`.
   `upstream-error` дублира като мониторинг на отказите на официалните системи.

Заявки към данните: SQL през Analytics Engine API (месечният Action агрегира и
комитва JSON до МВР файловете, двата слоя минават през един build pipeline).
При публикуване на проценти от проверките: видима бележка, че извадката е
самоселектирана („данните са от доброволни проверки в сайта и не са
представителна извадка“).

### Rate limit на /api/check/*

Два слоя:

1. **В кода** (`src/lib/checks/rate-limit.ts`): 30 заявки/мин на IP, връща 429.
   На Workers това е per-isolate → защита в дълбочина, не основната линия.
2. **Cloudflare WAF** (основната линия) — изисква сайтът да е на ваш домейн в зоната:
   Dashboard → домейнът → **Security → WAF → Rate limiting rules → Create rule**:
   - Expression: `(starts_with(http.request.uri.path, "/api/check/"))`
   - Characteristics: IP адрес
   - Rate: напр. 20 заявки / 10 секунди → Action: **Block** за 1 минута
   На Free плана имате 1 rate limiting правило — това е правилното място за него.

### Напомняния по имейл, вход и „За фирми“

Човек въвежда номер и имейл (на `/napomnyane` или под резултата от проверка), получава 6-цифрен код
и влиза в „гаража“ (`/garazh`): до 10 коли с винетка, ГО и ГТП. Писма тръгват 14 и 3 дни преди всеки
срок (за кратки винетки — в деня преди). Пароли няма.

**Включване.** Всичко освен базата вече е в кода и в `wrangler.jsonc` (`send_email`, `EMAIL_FROM`, cron).
Остава една команда, веднъж:

```sh
npx wrangler d1 migrations apply ponomer --remote
```

Тя прилага `migrations/0002_accounts.sql`: създава `users`, `login_codes`, `sessions`, `cars`,
`deadlines` и маха старите `reminders` и `reminder_tokens` (празни, функцията не е била пускана).
**Докато не се приложи, входът е изключен** (`accountsReady` в `src/lib/reminders/types.ts`):
`/api/account/*` отговаря с 404, `/garazh` води към `/napomnyane`, а там пише „Включваме ги скоро“.
Затова редът деплой → миграция е безопасен.

После проверете: влезте със свой имейл от `/napomnyane`, добавете кола и вижте дали кодът идва.
`npx wrangler tail` показва ред `[reminders] {...}` при всяко пускане на cron-а. Подателят
`no-reply@ponomer.com` иска домейнът да е включен в Cloudflare → *Email Service* → *Email Sending*
(SPF/DKIM записите са добавени); отговорите отиват на `SITE.email`.

Какво е добре да знаете:

- **Регистрите се питат преди писмото.** За винетка и ГО cron-ът проверява на място: ако срокът е
  подновен, записва новата дата и не праща. Ако регистърът не отговори, писмото тръгва с последната
  известна дата и го казва. За ГО се пита за деня след изтичането, така се вижда и предварително
  купена полица. **ГТП е изключение**: ИААА иска код от картинка, който не се заобикаля, затова датата
  е от проверка на самия човек или от знака на стъклото.
- **Cron.** `17 5-8 * * *` (UTC) пуска задачата четири пъти сутрин, до 60 души на пускане
  (`REMINDERS_PER_RUN` във `vars` го променя). Изпратеното се отбелязва и не се повтаря. Същата
  задача обновява изтекли и липсващи срокове и чисти старите кодове, сесии и записи.
- **Лимит на заявките.** Един човек струва 2–4 заявки към регистри плюс D1. Безплатният план на
  Workers позволява 50 външни заявки на извикване, затова за реална употреба е нужен платен план.
  Той включва и 3000 писма на месец, после $0.35 за 1000.
- **Какво се пази** (`migrations/0002_accounts.sql`): имейл, номера, имена на коли, дати, вид на
  винетката или застраховател, пратени писма. Кодове, връзки и сесии са само като хеш. IP адреси не
  се пазят, а отпечатъците за лимитите се трият след ден. Обещанията към потребителя са в
  `src/pages/poveritelnost.astro`; `tests/privacy.test.mjs` ги сверява с кода.
- **Защита на входа**: ALTCHA proof-of-work (ключът се създава сам в `app_secrets`), лимити по IP и по
  имейл, 5 опита на код, 20 минути валидност. Връзката от писмото иска натискане на бутон, защото
  пощенските скенери отварят връзките предварително. WAF правилото по-горе може да покрие и `/api/account/`.
- **Отписване.** Връзката в писмото работи без вход, а Gmail и Apple Mail показват свой бутон
  (List-Unsubscribe, RFC 8058). „Изтрий профила“ в гаража трие всичко веднага.
- **`/za-firmi`** събира интерес към планирана услуга за автопаркове и иска само D1 (миграция 0001).
- **Локално**: `npm run build:cloudflare`, после
  `npx wrangler d1 migrations apply ponomer --local && npx wrangler dev`. Писмата не се изпращат:
  wrangler ги записва във файлове и показва пътя им. `npm run check:worker` проверява маршрутите,
  а `curl "localhost:8787/cdn-cgi/handler/scheduled?cron=x"` пуска cron-а.

### Реклама и съгласие

Банерът за съгласие (`ConsentBanner.astro`) се монтира на всяка страница; изборът се пази в
localStorage `cookie-consent`. Google Analytics (gtag в `Base.astro`) се зарежда само при
стойност `granted` и слуша събитието `cookie-consent-change` за късно съгласие. Бъдещият
рекламен loader (`ADS_ENABLED` в `src/lib/site.ts`, по подразбиране `false`) трябва да следва
същия модел. Инструменталните страници остават без реклама и при включен флаг.

## Архитектура

| Път | Какво е |
|---|---|
| `src/lib/site.ts` | Бранд, домейн, официални източници, навигация |
| `src/data/vignette-prices.ts` | **Единственият източник на истина за цените** — обновява се само тук |
| `src/lib/checks/` | Адаптери за проверките (винетка / ГО / ГТП) с общ интерфейс `CheckResult` |
| `src/pages/api/check/[kind].ts` | API маршрут, който клиентският widget вика |
| `src/lib/checks/result-view.ts` | Редът с резултат (дни, цвят, бележка) — един за проверките и за гаража |
| `src/lib/reminders/` | Вход, гараж и напомняния: сесии, коли и срокове в D1, писма, ALTCHA, cron, запитвания от фирми |
| `src/data/renew-links.ts` | Връзката „поднови“ за всеки вид срок — и единственото място за партньорски URL |
| `src/worker.ts` | Входна точка на Worker-а: Astro + cron handler-ът за напомнянията |
| `migrations/` | Схемата на D1 базата |
| `src/components/CheckHero.astro` | Зеленият „пътен знак“ с проверката — началото на всяка инструментална страница |
| `src/components/PlateCheck.astro` | Входът като регистрационна табела |
| `src/content/statii/` | Статиите (Markdown + FAQ в frontmatter → FAQPage schema) |

### Статус на интеграциите (прегледан на 29.12.2026)

- **Винетка (БГ ТОЛ): автоматично.** `GET https://check.bgtoll.bg/check/vignette/plate/BG/{номер}`.
  2-минутен кеш, fallback с поле `reason` за диагностика. check.bgtoll.bg връща 403 на клиенти от
  центрове за данни извън БГ, но fetch от Cloudflare Workers минава.
- **ГО (Гаранционен фонд): автоматично**, `src/lib/checks/insurance.ts`. Приема и бъдеща дата, което
  напомнянията ползват, за да видят предварително купена полица. Не показва дали вноските са платени.
- **ГТП (ИААА): с код от картинка.** `src/lib/checks/gtp-relay.ts` пренася картинката и отговора, а
  кодът се преписва от човека. „Няма преглед“ и „услугата не отговаря“ са различни резултати, а от
  отговора към браузъра отива само срокът (без VIN). Път напред: официално искане
  (`docs/iaaa-data-request.md`).
- **Глоби (КАТ):** изискват ЕГН + документ → нарочно guide-страница без вход за данни (`/globi/proverka`).
- Публичен API за частни сайтове няма при нито един от трите регистъра. RegiX е само за администрации
  и лица с нормативно основание.

### SEO/GEO

- Хъб-и-спици: инструментите са хъбове, статиите фунелират към тях
- Schema: `WebSite` навсякъде, `WebApplication` на инструментите, `Article`+`FAQPage` на статиите,
  `BreadcrumbList` сайтуайд, `Product` на ценовите подстраници
- `sitemap-index.xml` (автоматичен) + `robots.txt`; канонични URL-и без trailing slash
  и без `.html`; началото е `https://ponomer.com/` (canonical, og:url, sitemap и schema)
- Цените в заглавията идват от `src/data/vignette-prices.ts` и `src/data/gtp-prices.ts`
- Директен отговор в първите две изречения на всяка статия + FAQ блок — GEO-friendly формат
- Цените са в EUR (основно) и BGN с видим „последна проверка на данните“ timestamp

#### Пренасочвания

`public/_redirects` прави `/път.html`, `/път/` и `/index.html` → 301 към каноничния URL.
Без него статичните assets на Cloudflare пренасочват със 307 (временно) и Google
държи старите адреси в индекса. `tests/redirects.test.mjs` проверява всеки стар URL
от Search Console, че каноничните не се пренасочват и че няма цикли. На живо:
`npm run build:cloudflare && npx wrangler dev`, после `curl -I localhost:8787/gtp/proverka.html`.

### Смяна на домейна

Едно място: `SITE_URL` в `astro.config.mjs` и `SITE` в `src/lib/site.ts` (+ `public/robots.txt`).

### Монетизация (когато дойде моментът)

- Партньорските линкове за „купи винетка“ се добавят в `channels` на `src/pages/vinetka/kupi.astro`
  (с `rel="sponsored"`)
- Връзката под изтичащ/липсващ срок и в писмата за напомняне идва от `src/data/renew-links.ts`:
  попълнете `partnerUrl` и `partnerName` за съответния вид. Тогава връзката става
  `rel="sponsored"`, а до нея — и в картата с резултата, и в писмото — излиза разкритието
  „Връзката е партньорска: …“. Празни полета = връзка към страница на сайта, без разкритие
- Инструменталните страници остават чисти от реклама — скорост и доверие първо

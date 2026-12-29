// Проверява маршрутите, които worker-ът рендерира при заявка, срещу работещ worker.
// Първо го пуснете:  npm run build:cloudflare && npx wrangler dev
// после:             node scripts/check-worker.mjs [base-url]   (по подразбиране http://localhost:8787)
//
// Скриптът сам разпознава състоянието по заглавието x-reminders на проверките:
//   изключено (няма D1/EMAIL binding или миграция 0002) — входът е 404;
//   включено — challenge, валидиране на заявката, личните страници и формата за фирми.
// Не праща писма и не създава профили: заявките са само невалидни.
import assert from "node:assert/strict";

const base = (process.argv[2] ?? "http://localhost:8787").replace(/\/$/, "");
const get = (path, init) => fetch(base + path, { redirect: "manual", ...init });
const decode = (s) => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');

// Сайтът работи както преди
assert.equal((await get("/")).status, 200, "/");
const check = await get("/api/check/inspection?plate=CB1234AB");
assert.equal(check.status, 200);
assert.equal((await check.json()).status, "manual", "ГТП остава зад captcha-та на ИААА");
const legacy = await get("/gtp/proverka.html");
assert.equal(legacy.status, 301);
assert.equal(new URL(legacy.headers.get("location"), base).pathname, "/gtp/proverka");

// Шрифтовете от CSS-а се сервират
const home = await (await get("/")).text();
const cssPath = home.match(/href="(\/_astro\/[^"]+\.css)"/)[1];
const css = await (await get(cssPath)).text();
const fonts = [...css.matchAll(/url\(([^)]+\.woff2)\)/g)].map((m) => m[1]);
assert.ok(fonts.length >= 2, "Sofia Sans и Sofia Sans Condensed са в CSS-а");
for (const font of fonts) assert.equal((await get(new URL(font, base + cssPath).pathname)).status, 200, font);

const enabled = check.headers.get("x-reminders") === "on";
console.log(`Напомняния: ${enabled ? "включени" : "изключени"} (${base})`);

// /za-firmi — описанието се показва винаги
const fleetRes = await get("/za-firmi");
assert.equal(fleetRes.status, 200);
const fleet = await fleetRes.text();
assert.match(fleet, /<h1[^>]*>За фирми и автопаркове<\/h1>/);
assert.match(fleet, /Планирана услуга — още не е налична/);
const title = decode(fleet.match(/<title>([^<]*)<\/title>/)[1]);
const description = decode(fleet.match(/<meta name="description" content="([^"]*)"/)[1]);
assert.ok(title.length <= 60, `заглавие ${title.length}`);
assert.ok(description.length >= 120 && description.length <= 155, `описание ${description.length}`);
assert.ok(fleet.includes('<link rel="canonical" href="https://ponomer.com/za-firmi"'));
assert.equal((await get("/napomnyane/nesto-drugo")).status, 404);

const formPost = (body) =>
  get("/za-firmi", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: base }, body });
const start = (body) =>
  get("/api/account/start", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) });

const PRIVATE = ["/garazh", "/vhod?t=nepoznat", "/napomnyane/otpisvane?u=1.nepoznat"];

if (!enabled) {
  assert.equal((await get("/api/account/challenge")).status, 404);
  assert.equal((await start({ email: "a@example.com" })).status, 404);
  for (const path of PRIVATE) assert.equal((await get(path)).headers.get("location"), "/napomnyane", path);
}

const hasDb = /data-lead-form/.test(fleet);
if (!hasDb) {
  assert.ok(fleet.includes("data-lead-off") && !/<form/.test(fleet), "без D1 формата е скрита");
  assert.equal((await formPost("email=a%40example.com")).status, 404);
} else {
  assert.match(fleet, /<form method="post"/);
  for (const field of ["email", "company", "vehicles", "needs", "budget", "consent", "website"]) {
    assert.ok(fleet.includes(`name="${field}"`), `поле ${field}`);
  }
  const invalid = await formPost("email=greshen&company=Firma+OOD&budget=0");
  assert.equal(invalid.status, 400);
  const html = await invalid.text();
  assert.match(html, /role="alert"/);
  assert.ok(html.includes('value="greshen"') && html.includes('value="Firma OOD"'), "стойностите се връщат");
  assert.equal((await formPost("email=a%40example.com")).status, 400);
}

if (enabled) {
  const challenge = await (await get("/api/account/challenge")).json();
  assert.equal(challenge.algorithm, "SHA-256");
  assert.ok(challenge.challenge && challenge.salt && challenge.signature && challenge.maxNumber > 0);

  const bad = await start({ email: "не-е-имейл", plate: "CB1234AB" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "invalid_email");
  const noCaptcha = await start({ email: "a@example.com", plate: "CB1234AB" });
  assert.equal(noCaptcha.status, 400);
  assert.equal((await noCaptcha.json()).error, "captcha");
  const foreign = await get("/api/account/start", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" });
  assert.equal(foreign.status, 403);

  const garage = await get("/garazh");
  assert.equal(garage.status, 303, "без вход гаражът води към формата");
  assert.equal(garage.headers.get("location"), "/napomnyane");

  for (const [path, status] of [[PRIVATE[1], 410], [PRIVATE[2], 200]]) {
    const res = await get(path);
    assert.equal(res.status, status, path);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const html = await res.text();
    assert.match(html, /<meta name="robots" content="noindex/);
    assert.ok(!html.includes("googletagmanager"), "без Google Analytics на страниците с токен");
  }
  // Еднокликово отписване от пощенски клиент (RFC 8058): POST без Origin
  const oneClick = await get(PRIVATE[2], {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  });
  assert.equal(oneClick.status, 200, "непознат профил; заявката не е спряна от проверка за произход");
}

console.log("Проверките на worker-а минаха.");

// Твърденията за данните трябва да са верни и в двете състояния на сайта: без
// настроени напомняния нищо не се пази; с напомняне се пази точно описаното.
// Чете build-а (dist/client) — пуска се след `npm run build`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HINT_COOKIE, SESSION_COOKIE } from "../src/lib/reminders/cookies.ts";
import { SESSION_DAYS } from "../src/lib/reminders/accounts.ts";
import { IDLE_ACCOUNT_YEARS, LEAD_TTL_DAYS, LOGIN_TTL_MINUTES } from "../src/lib/reminders/store.ts";

const client = fileURLToPath(new URL("../dist/client/", import.meta.url));
const skip = !existsSync(`${client}poveritelnost.html`) && "няма build — пуснете npm run build";
const text = (file) =>
  readFileSync(client + file, "utf8")
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

test("поверителност: какво се пази при напомняне, докога, кой го обработва и как се трие", { skip }, () => {
  const html = readFileSync(`${client}poveritelnost.html`, "utf8");
  assert.ok(html.includes('id="napomnyaniya"') && html.includes('id="za-firmi"'), "котвите от формите");
  const page = text("poveritelnost.html");
  assert.match(page, /по подразбиране не пазим нищо за вас/);
  for (const stored of ["имейл адреса ви", "регистрационния номер", "датите на винетката", "вида на винетката или застрахователя", "кои напомняния вече са изпратени"]) {
    assert.ok(page.includes(stored), stored);
  }
  // сроковете в текста са същите като в кода
  assert.ok(page.includes(`важат ${LOGIN_TTL_MINUTES} минути`));
  assert.ok(page.includes(`до ${SESSION_DAYS} дни от последното посещение`));
  assert.ok(page.includes(`не е отварян ${IDLE_ACCOUNT_YEARS} години`));
  assert.equal(LEAD_TTL_DAYS, 730);
  assert.match(page, /най-късно след 24 месеца/);
  assert.match(page, /Cloudflare/);
  assert.match(page, /„Спри напомнянията“/);
  assert.match(page, /„Изтрий профила“/);
  // имената на бисквитките и споменатите бутони са истинските
  assert.ok(page.includes(SESSION_COOKIE) && page.includes(HINT_COOKIE));
  const garage = readFileSync(new URL("../src/pages/garazh.astro", import.meta.url), "utf8");
  assert.ok(garage.includes("Изтрий профила"));
});

test("старите обещания „нищо не се пази“ са заменени навсякъде с вярното и в двете състояния", { skip }, () => {
  for (const file of ["poveritelnost.html", "index.html", "za-proekta.html", "vinetka/proverka.html"]) {
    const page = text(file);
    assert.ok(!page.includes("ние просто нямаме такива данни"), file);
    assert.ok(!/не съхранява регистрационни номера, свързани с лични данни/.test(page), file);
    assert.ok(!/Номерата не се съхраняват, свързани с личност/.test(page), file);
    assert.ok(!/Не съхраняваме регистрационни номера, свързани с личност/.test(page), file);
  }
  assert.match(text("index.html"), /Сайтът не съхранява регистрационни номера, освен ако сами поискате напомняне по имейл\./);
});

test("every POST endpoint checks the request origin itself (Astro's built-in check is off)", () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.match(read("astro.config.mjs"), /checkOrigin:\s*false/);
  assert.match(read("src/pages/api/gtp/check.ts"), /if \(!sameOrigin\(request\)\) return json\(\{ error: "forbidden" \}, 403\)/);
  assert.match(read("src/lib/reminders/api.ts"), /if \(!sameOrigin\(request\)\) return fail\(403, "forbidden"\)/);
  assert.match(read("src/lib/reminders/leads.ts"), /if \(!sameOrigin\(request\)\)/);
  assert.match(read("src/lib/reminders/garage-page.ts"), /if \(!sameOrigin\(request\)\) return new Response\([^)]*403/);
  assert.match(read("src/pages/vhod.astro"), /if \(!sameOrigin\(Astro\.request\)\) return new Response\([^)]*403/);
  // Само спирането на писмата минава без Origin: пощите го пращат така (RFC 8058)
  assert.match(read("src/pages/napomnyane/otpisvane.astro"), /if \(action !== "off" && !sameOrigin\(Astro\.request\)\) return new Response\([^)]*403/);
});

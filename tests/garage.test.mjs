// Гаражът и сутрешната задача върху истинска локална D1. Регистрите са
// подменени: тестовете не пращат заявки навън. Часовникът е фалшив.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { freshD1, emptyTables, fakeEmail, rows } from "./helpers/d1.mjs";
import { finishLogin, setMail } from "../src/lib/reminders/accounts.ts";
import { runDaily } from "../src/lib/reminders/cron.ts";
import { addDays } from "../src/lib/reminders/dates.ts";
import {
  addCar, cleanLabel, findCar, listCars, MAX_CARS, nextDeadline, parseManualDate, refreshCar, removeCar, saveDeadline, saveInspection, setLabel,
} from "../src/lib/reminders/garage.ts";

const NOW = new Date("2026-12-29T07:17:00Z");
const TODAY = "2026-12-29";
const day = (n) => addDays(TODAY, n);
const at = (days) => new Date(NOW.getTime() + days * 86_400_000);

let db, dispose, email, env;
before(async () => {
  ({ db, dispose } = await freshD1());
});
after(() => dispose());
beforeEach(async () => {
  await emptyTables(db);
  email = fakeEmail();
  env = { DB: db, EMAIL: email, EMAIL_FROM: "no-reply@ponomer.com" };
});

const user = async (address = "ivan@example.com") => (await finishLogin(db, address, null, NOW)).user;
const ok = (kind, validTo, extra = {}) => ({ kind, status: "ok", valid: true, validTo: `${validTo}T23:59:59`, checkedAt: NOW.toISOString(), ...extra });
const none = (kind) => ({ kind, status: "ok", valid: false, checkedAt: NOW.toISOString() });
const down = (kind) => ({ kind, status: "manual", officialUrl: "", note: "", checkedAt: NOW.toISOString() });

/** Подменени регистри; calls записва какво е питано. */
function registers({ vignette, insurance } = {}) {
  const calls = [];
  return {
    calls,
    vignette: async (plate) => (calls.push(["vignette", plate]), vignette?.(plate) ?? down("vignette")),
    insurance: async (plate, onDate) => (calls.push(["go", plate, onDate]), insurance?.(plate, onDate) ?? down("insurance")),
  };
}
const deadlines = () => rows(db, "SELECT * FROM deadlines ORDER BY car_id, kind");

/** Кола със срокове, научени преди 60 дни */
async function carWith(owner, plate, dates) {
  const car = await addCar(db, owner.id, plate, NOW);
  for (const [kind, validTo] of Object.entries(dates)) {
    await saveDeadline(db, car.id, { kind, validTo, source: kind === "gtp" ? "manual" : "register" }, at(-60));
  }
  return car;
}

test("гараж: добавяне, повторно добавяне, лимит, чужда кола не се вижда и не се трие", async () => {
  const [me, other] = [await user(), await user("drug@example.com")];
  const car = await addCar(db, me.id, "CB1234AB", NOW);
  assert.equal((await addCar(db, me.id, "CB1234AB", NOW)).id, car.id);
  for (let i = 1; i < MAX_CARS; i++) assert.ok(await addCar(db, me.id, `CB000${i}AB`, NOW));
  assert.equal(await addCar(db, me.id, "CB9999AB", NOW), null, "над лимита");
  assert.equal((await addCar(db, me.id, "CB1234AB", NOW)).id, car.id, "вече добавената се намира и при пълен гараж");

  assert.equal(await findCar(db, other.id, car.id), null);
  await removeCar(db, other.id, car.id);
  await setLabel(db, other.id, car.id, "чуждо");
  assert.equal((await findCar(db, me.id, String(car.id))).label, null);
  for (const bad of ["", "abc", "-1", "1.5", null]) assert.equal(await findCar(db, me.id, bad), null);
  await removeCar(db, me.id, car.id);
  assert.equal((await listCars(db, me.id)).length, MAX_CARS - 1);
  assert.equal(cleanLabel("  Голфът \n на   Мария "), "Голфът на Мария");
  assert.equal(cleanLabel("   "), null);
});

test("справка: записва винетка и ГО, отказал регистър не трие старото", async () => {
  const me = await user();
  const car = await addCar(db, me.id, "CB1234AB", NOW);
  const good = registers({ vignette: () => ok("vignette", day(29), { detail: "Годишна винетка" }), insurance: () => none("insurance") });
  assert.deepEqual(await refreshCar(db, car, NOW, good), { failed: [] });
  let [state] = await listCars(db, me.id);
  assert.equal(state.deadlines.vignette.valid_to, day(29));
  assert.equal(state.deadlines.vignette.detail, "Годишна винетка");
  assert.equal(state.deadlines.go.valid_to, null, "регистърът казва, че няма");

  const { failed } = await refreshCar(db, car, at(5), registers());
  assert.deepEqual(failed.sort(), ["go", "vignette"]);
  [state] = await listCars(db, me.id);
  assert.equal(state.deadlines.vignette.valid_to, day(29));
  assert.equal(state.deadlines.vignette.checked_on, TODAY, "последната успешна справка");
  assert.deepEqual(nextDeadline([state], TODAY).kind, "vignette");
});

test("нова дата нулира отметките за писма, същата — не", async () => {
  const me = await user();
  const car = await carWith(me, "CB1234AB", { vignette: day(10) });
  await db.prepare("UPDATE deadlines SET sent_14_at = 'x', send_failures = 2").run();
  await saveDeadline(db, car.id, { kind: "vignette", validTo: day(10), source: "register" }, NOW);
  let [row] = await deadlines();
  assert.equal(row.sent_14_at, "x");
  assert.equal(row.known_since, day(-60));
  assert.equal(row.checked_on, TODAY);
  await saveDeadline(db, car.id, { kind: "vignette", validTo: day(375), source: "register" }, NOW);
  [row] = await deadlines();
  assert.equal(row.sent_14_at, null);
  assert.equal(row.send_failures, 0);
  assert.equal(row.known_since, TODAY);
});

test("дата на ГТП: на ръка или от справката на влязъл потребител", async () => {
  assert.equal(parseManualDate(day(200), TODAY), day(200));
  assert.equal(parseManualDate(day(-30), TODAY), day(-30), "вече изтекъл преглед");
  for (const bad of ["", "01.06.2027", "2027-02-30", day(4 * 366), "1999-01-01", null, 5]) assert.equal(parseManualDate(bad, TODAY), null, String(bad));
  const me = await user();
  await addCar(db, me.id, "CB1234AB", NOW);
  assert.equal(await saveInspection(db, me.id, "CB9999AB", day(100), NOW), false, "колата не е в гаража");
  assert.equal(await saveInspection(db, me.id, "CB1234AB", day(100), NOW), true);
  assert.equal((await deadlines())[0].valid_to, day(100));
});

test("cron: пита регистъра и праща едно писмо на човек за всички срокове", async () => {
  const me = await user();
  await carWith(me, "CB1234AB", { vignette: day(14), go: day(3), gtp: day(200) });
  await carWith(me, "A1111AA", { gtp: day(12) });
  const r = registers({ vignette: () => ok("vignette", day(14)), insurance: (_p, on) => (on ? none("insurance") : ok("insurance", day(200))) });
  const result = await runDaily(env, NOW, { registers: r });
  assert.equal(result.due, 1);
  assert.equal(result.sent, 1);
  assert.equal(email.sent.length, 1);
  const { to, subject, text, html, headers } = email.sent[0];
  assert.equal(to, "ivan@example.com");
  assert.match(subject, /^Изтичат 3 срока за 2 коли, първият след 3 дни$/);
  assert.match(text, /Гаранционния фонд няма нова полица за след тази дата/);
  assert.match(text, /БГ ТОЛ показва същата дата/);
  assert.match(text, /ИААА иска код/);
  assert.ok(!text.includes("CB 1234 AB: техническият"), "прегледът след 200 дни не е в писмото");
  assert.match(headers["List-Unsubscribe"], /^<https:\/\/ponomer\.com\/napomnyane\/otpisvane\?u=\d+\.[0-9a-f]{32}>$/);
  assert.ok(html.includes("CB 1234 AB") && html.includes("A 1111 AA"));
  assert.deepEqual(r.calls.find((c) => c[0] === "go" && c[2]), ["go", "CB1234AB", day(4)], "ГО се пита за деня след изтичането");

  const again = await runDaily(env, NOW, { registers: r });
  assert.equal(again.due, 0, "второто пускане същата сутрин не праща нищо");
  assert.equal(email.sent.length, 1);
});

test("cron: подновеното не стига до писмо, а новата дата се записва", async () => {
  const me = await user();
  await carWith(me, "CB1234AB", { vignette: day(14), go: day(3) });
  const r = registers({ vignette: () => ok("vignette", day(379)), insurance: () => ok("insurance", day(368)) });
  const result = await runDaily(env, NOW, { registers: r });
  assert.equal(result.renewed, 2);
  assert.equal(email.sent.length, 0);
  assert.deepEqual((await deadlines()).map((d) => [d.kind, d.valid_to, d.known_since]), [["go", day(368), TODAY], ["vignette", day(379), TODAY]]);
  // догодина напомнянето тръгва само, без човекът да прави нищо
  const next = await runDaily(env, at(365), { registers: registers({ vignette: () => ok("vignette", day(379)), insurance: () => none("insurance") }) });
  assert.equal(next.sent, 1);
});

test("cron: регистърът не отговаря → писмото тръгва с последната дата и го казва; изчезнала винетка се казва", async () => {
  const me = await user();
  await carWith(me, "CB1234AB", { go: day(3) });
  await runDaily(env, NOW, { registers: registers() });
  assert.match(email.sent[0].text, /Гаранционният фонд не отговори, затова датата е от справката на 30 октомври 2026 г\./);

  const other = await user("drug@example.com");
  await carWith(other, "CB2222AB", { vignette: day(3) });
  await runDaily(env, NOW, { registers: registers({ vignette: () => none("vignette") }) });
  assert.match(email.sent[1].text, /не се вижда в БГ ТОЛ/);
});

test("cron: спрени писма, срок извън прозореца и дата, научена твърде късно, не тръгват", async () => {
  const off = await user();
  await carWith(off, "CB1234AB", { gtp: day(3) });
  await setMail(db, off.id, false, NOW);
  const later = await user("drug@example.com");
  await carWith(later, "CB2222AB", { gtp: day(15) });
  const late = await addCar(db, later.id, "CB3333AB", NOW);
  await saveDeadline(db, late.id, { kind: "gtp", validTo: day(10), source: "manual" }, NOW);
  assert.equal((await runDaily(env, NOW, { registers: registers() })).due, 0);
  assert.equal((await runDaily(env, at(1), { registers: registers() })).sent, 1, "утре са 14 дни преди срока");
  await setMail(db, off.id, true, NOW);
  assert.equal((await runDaily(env, at(1), { registers: registers() })).sent, 1);
});

test("cron: лимит на хора; грешка в домейна спира, грешка в получателя — до 3 опита", async (t) => {
  t.mock.method(console, "error", () => {});
  for (let i = 0; i < 3; i++) await carWith(await user(`u${i}@example.com`), "CB1234AB", { gtp: day(3) });
  assert.equal((await runDaily({ ...env, REMINDERS_PER_RUN: "2" }, NOW, { registers: registers() })).sent, 2);
  assert.equal((await runDaily(env, NOW, { registers: registers() })).sent, 1);

  await emptyTables(db);
  await carWith(await user(), "CB1234AB", { gtp: day(3) });
  email.failWith = "E_DAILY_LIMIT_EXCEEDED";
  assert.equal((await runDaily(env, NOW, { registers: registers() })).stopped, "E_DAILY_LIMIT_EXCEEDED");
  assert.equal((await deadlines())[0].send_failures, 0);
  email.failWith = "E_RECIPIENT_SUPPRESSED";
  for (let i = 0; i < 3; i++) assert.equal((await runDaily(env, NOW, { registers: registers() })).failed, 1);
  assert.equal((await runDaily(env, NOW, { registers: registers() })).due, 0);
});

test("cron: изтеклите и липсващите срокове се проверяват пак, но не всеки ден", async () => {
  const me = await user();
  const car = await carWith(me, "CB1234AB", { vignette: day(-1), go: day(200), gtp: day(-1) });
  let r = registers({ vignette: () => none("vignette") });
  assert.equal((await runDaily(env, NOW, { registers: r })).rechecked, 1);
  assert.deepEqual(r.calls, [["vignette", "CB1234AB"]], "ГТП не се пита — иска код");
  assert.equal((await deadlines()).find((d) => d.kind === "vignette").valid_to, null);
  assert.equal((await runDaily(env, at(3), { registers: r })).rechecked, 0);
  r = registers({ vignette: () => ok("vignette", day(370)) });
  assert.equal((await runDaily(env, at(7), { registers: r })).rechecked, 1, "след седмица новата винетка влиза сама");
  assert.equal((await deadlines()).find((d) => d.kind === "vignette").valid_to, day(370));

  // кола, за която регистърът още не е отговарял
  await addCar(db, me.id, "CB2222AB", NOW);
  r = registers({ vignette: () => ok("vignette", day(50)), insurance: () => ok("insurance", day(60)) });
  assert.equal((await runDaily(env, NOW, { registers: r })).rechecked, 2);
  assert.equal((await rows(db, "SELECT * FROM deadlines WHERE car_id <> ?", car.id)).length, 2);
});

test("cron: без профили само чисти записите на фирмите", async () => {
  const old = await freshD1("0001");
  try {
    const lead = (createdAt) =>
      old.db.prepare("INSERT INTO business_leads (email, vehicles, needs, budget, consent_at, created_at) VALUES ('f@example.com', '2-5', 'list', '0', ?1, ?1)").bind(createdAt).run();
    await lead(at(-731).toISOString());
    await lead(at(-700).toISOString());
    const result = await runDaily({ DB: old.db, EMAIL: email }, NOW);
    assert.equal(result.stopped, "accounts_off");
    assert.equal(result.cleaned.leads, 1);
  } finally {
    await old.dispose();
  }
});

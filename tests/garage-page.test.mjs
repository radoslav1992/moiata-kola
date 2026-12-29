// Формите в гаража: всяка промяна иска вход и заявка от същия сайт, завършва с
// пренасочване и никога не пипа кола на друг потребител.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { freshD1, emptyTables, rows } from "./helpers/d1.mjs";
import { finishLogin, SESSION_COOKIE } from "../src/lib/reminders/accounts.ts";
import { garagePost } from "../src/lib/reminders/garage-page.ts";

const NOW = new Date("2026-12-29T09:00:00Z");
const ORIGIN = "https://ponomer.com";
let db, dispose;
let ip = 0;
before(async () => ({ db, dispose } = await freshD1()));
after(() => dispose());
beforeEach(() => emptyTables(db));

const registers = {
  vignette: async () => ({ kind: "vignette", status: "ok", valid: true, validTo: "2027-05-01T23:59:59", checkedAt: "" }),
  insurance: async () => ({ kind: "insurance", status: "manual", officialUrl: "", note: "", checkedAt: "" }),
};
const login = async (email) => (await finishLogin(db, email, null, NOW)).token;

async function post(token, fields, headers = {}) {
  const res = await garagePost(
    new Request(`${ORIGIN}/garazh`, {
      method: "POST",
      headers: { origin: ORIGIN, "cf-connecting-ip": `198.51.100.${++ip}`, ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}), ...headers },
      body: new URLSearchParams(fields),
    }),
    db,
    NOW,
    registers,
  );
  return { status: res.status, to: res.headers.get("location"), cookies: res.headers.getSetCookie() };
}
const cars = () => rows(db, "SELECT * FROM cars ORDER BY id");
const deadline = async (kind) => (await rows(db, "SELECT * FROM deadlines WHERE kind = ?", kind))[0];

test("без вход → към формата за вход; от чужд сайт → 403", async () => {
  assert.deepEqual((await post(null, { action: "add", plate: "CB1234AB" })).to, "/napomnyane");
  const token = await login("ivan@example.com");
  assert.equal((await post(token, { action: "delete" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await rows(db, "SELECT * FROM users")).length, 1);
});

test("добавяне, име, дата на ГТП, справка и махане на кола", async () => {
  const token = await login("ivan@example.com");
  assert.equal((await post(token, { action: "add", plate: "123" })).to, "/garazh?n=nomer");
  // кирилица и интервали като на табелата
  const added = await post(token, { action: "add", plate: "св 1234 ав", gtp: "2027-04-10" });
  const [car] = await cars();
  assert.equal(car.plate, "CB1234AB");
  assert.equal(added.status, 303);
  assert.equal(added.to, `/garazh?n=dobavena#kola-${car.id}`);
  assert.equal((await deadline("gtp")).valid_to, "2027-04-10");

  const id = String(car.id);
  await post(token, { action: "label", car: id, label: "  Семейната  " });
  assert.equal((await cars())[0].label, "Семейната");
  assert.match((await post(token, { action: "gtp-date", car: id, date: "1999-01-01" })).to, /n=data/);
  assert.match((await post(token, { action: "gtp-date", car: id, date: "2027-06-01" })).to, /n=zapazeno/);
  assert.equal((await deadline("gtp")).valid_to, "2027-06-01");

  // ГО не отговори: винетката се записва, а човекът научава
  assert.match((await post(token, { action: "refresh", car: id })).to, /n=registar/);
  assert.equal((await deadline("vignette")).valid_to, "2027-05-01");

  assert.equal((await post(token, { action: "remove", car: id })).to, "/garazh?n=mahnata");
  assert.equal((await cars()).length, 0);
  assert.equal((await rows(db, "SELECT * FROM deadlines")).length, 0);
});

test("чужда кола не може да се пипа", async () => {
  const owner = await login("ivan@example.com");
  await post(owner, { action: "add", plate: "CB1234AB" });
  const [car] = await cars();
  const other = await login("petar@example.com");
  for (const action of ["remove", "label", "refresh", "gtp-date"]) {
    assert.equal((await post(other, { action, car: String(car.id), label: "x", date: "2027-06-01" })).to, "/garazh");
  }
  assert.deepEqual(await cars(), [car]);
  assert.equal((await rows(db, "SELECT * FROM deadlines")).length, 0);
});

test("писма, изход и изтриване на профила", async () => {
  const token = await login("ivan@example.com");
  await post(token, { action: "mail-off" });
  assert.ok((await rows(db, "SELECT * FROM users"))[0].mail_off_at);
  await post(token, { action: "mail-on" });
  assert.equal((await rows(db, "SELECT * FROM users"))[0].mail_off_at, null);

  const out = await post(token, { action: "logout" });
  assert.equal(out.to, "/");
  assert.ok(out.cookies.every((c) => c.includes("Max-Age=0")));
  assert.equal((await post(token, { action: "mail-off" })).to, "/napomnyane", "старата бисквитка вече не важи");

  const again = await login("ivan@example.com");
  assert.equal((await post(again, { action: "delete" })).to, "/napomnyane?iztrit=1");
  for (const table of ["users", "sessions", "cars", "deadlines"]) assert.equal((await rows(db, `SELECT * FROM ${table}`)).length, 0, table);
});

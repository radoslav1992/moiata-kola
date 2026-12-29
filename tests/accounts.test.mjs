// Вход по имейл върху истинска локална D1 (Miniflare): кодът, връзката, сесията,
// ограниченията и изключеното състояние преди миграция 0002. Часовникът е фалшив.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { freshD1, emptyTables, fakeEmail, rows } from "./helpers/d1.mjs";
import { handleChallenge, handleStart, handleVerify } from "../src/lib/reminders/api.ts";
import { currentUser, deleteAccount, endSession, finishLogin, maskEmail, peekLink, redeemLink, SESSION_COOKIE } from "../src/lib/reminders/accounts.ts";
import { newCode, readSignedUser, serverSecret, signUser, solveChallenge } from "../src/lib/reminders/crypto.ts";
import { solveAltcha } from "../src/lib/checks/altcha.ts";
import { cleanupAccounts } from "../src/lib/reminders/store.ts";
import { accountsReady } from "../src/lib/reminders/types.ts";

const NOW = new Date("2026-12-29T09:00:00Z");
const at = (days, minutes = 0) => new Date(NOW.getTime() + days * 86_400_000 + minutes * 60_000);

let db, dispose, email, env;
let ipCounter = 0;
const nextIp = () => `203.0.113.${++ipCounter}`;

before(async () => {
  ({ db, dispose } = await freshD1());
});
after(() => dispose());
beforeEach(async () => {
  await emptyTables(db);
  email = fakeEmail();
  env = { DB: db, EMAIL: email, EMAIL_FROM: "no-reply@ponomer.com" };
});

const request = (path, { body, ip = nextIp(), headers = {} } = {}) =>
  new Request(`https://ponomer.com${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { origin: "https://ponomer.com", "content-type": "application/json", "cf-connecting-ip": ip, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const read = async (res) => ({ status: res.status, body: await res.json(), cookies: res.headers.getSetCookie() });
const solved = async (now = NOW) => solveAltcha(await (await handleChallenge(request("/api/account/challenge"), env, now)).json());

async function start(fields = {}, { now = NOW, ip, headers } = {}) {
  const altcha = "altcha" in fields ? fields.altcha : await solved(now);
  return read(await handleStart(request("/api/account/start", { body: { email: "ivan@example.com", ...fields, altcha }, ip, headers }), env, now));
}
const verify = async (flow, code, { now = NOW, ip } = {}) =>
  read(await handleVerify(request("/api/account/verify", { body: { flow, code }, ip }), env, now));
const lastCode = () => email.sent.at(-1).subject.match(/^\d{6}/)[0];
const lastLink = () => email.sent.at(-1).text.match(/\/vhod\?t=([\w-]+)/)[1];
const withCookie = (cookies) => request("/garazh", { headers: { cookie: cookies.map((c) => c.split(";")[0]).join("; ") } });

test("код от писмото → профил, кола от проверката и сесия", async () => {
  const { status, body } = await start({ email: " Ivan@Example.com ", plate: "св 1234 ав", gtp: "2027-06-01" });
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body), ["flow"], "отговорът не издава дали имейлът е познат");
  assert.equal(email.sent[0].to, "ivan@example.com");
  assert.match(email.sent[0].text, /CB 1234 AB/);

  const wrong = await verify(body.flow, lastCode() === "000000" ? "111111" : "000000");
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, "wrong_code");
  assert.deepEqual(wrong.cookies, []);

  const code = lastCode();
  const ok = await verify(body.flow, `${code.slice(0, 3)} ${code.slice(3)}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.next, "/garazh");
  const [session, hint] = ok.cookies;
  assert.match(session, /^__Host-ponomer=[\w-]{43}; Path=\/; Max-Age=15552000; HttpOnly; Secure; SameSite=Lax$/);
  assert.match(hint, /^garazh=1; /);

  const me = await currentUser(withCookie(ok.cookies), db, NOW);
  assert.equal(me.user.email, "ivan@example.com");
  const [car] = await rows(db, "SELECT * FROM cars");
  assert.equal(car.plate, "CB1234AB");
  const [gtp] = await rows(db, "SELECT * FROM deadlines");
  assert.deepEqual([gtp.kind, gtp.valid_to, gtp.source], ["gtp", "2027-06-01", "manual"]);

  assert.equal((await verify(body.flow, code)).body.error, "expired_code", "кодът важи веднъж");
});

test("в базата няма код, токен или ключ в чист вид", async () => {
  const { body } = await start();
  const code = lastCode();
  const link = lastLink();
  const dump = JSON.stringify(await rows(db, "SELECT * FROM login_codes"));
  for (const secret of [body.flow, code, link]) assert.ok(!dump.includes(secret));
  const { cookies } = await verify(body.flow, code);
  const token = cookies[0].match(/=([\w-]+);/)[1];
  assert.ok(!JSON.stringify(await rows(db, "SELECT * FROM sessions")).includes(token));
});

test("пет грешни опита изхабяват кода; след 20 минути той не важи", async () => {
  let { body } = await start();
  const right = lastCode();
  const bad = right === "123456" ? "654321" : "123456";
  for (let i = 0; i < 5; i++) assert.equal((await verify(body.flow, bad)).body.error, "wrong_code");
  assert.equal((await verify(body.flow, right)).body.error, "expired_code");

  ({ body } = await start());
  assert.equal((await verify(body.flow, lastCode(), { now: at(0, 21) })).body.error, "expired_code");
  assert.equal((await verify("измислен-ключ", "123456")).status, 410);
});

test("паралелни опити не дават повече от пет", async () => {
  const { body } = await start();
  const right = lastCode();
  const bad = right === "123456" ? "654321" : "123456";
  const results = await Promise.all(Array.from({ length: 12 }, () => verify(body.flow, bad)));
  assert.equal(results.filter((r) => r.body.error === "wrong_code").length, 5);
});

test("връзката от писмото: прегледът не я хаби, влизането — да, заедно с кода", async () => {
  const { body } = await start({ plate: "CB1234AB" });
  const link = lastLink();
  assert.equal(await peekLink(db, link, NOW), "ivan@example.com");
  assert.equal(await peekLink(db, link, NOW), "ivan@example.com");
  assert.equal(await peekLink(db, link, at(0, 21)), null);
  const verdict = await redeemLink(db, link, NOW);
  assert.deepEqual(verdict, { status: "ok", email: "ivan@example.com", pending: { plate: "CB1234AB" } });
  assert.equal((await redeemLink(db, link, NOW)).status, "expired");
  assert.equal((await verify(body.flow, lastCode())).body.error, "expired_code");
});

test("второ влизане ползва същия профил; входът от нова проверка включва писмата пак", async () => {
  const first = await finishLogin(db, "ivan@example.com", null, NOW);
  await db.prepare("UPDATE users SET mail_off_at = ?").bind(NOW.toISOString()).run();
  const plain = await finishLogin(db, "ivan@example.com", null, at(1));
  assert.equal(plain.user.id, first.user.id);
  assert.ok((await rows(db, "SELECT mail_off_at FROM users"))[0].mail_off_at, "обикновен вход не пипа настройката");
  await finishLogin(db, "ivan@example.com", { plate: "CB1234AB" }, at(1));
  assert.equal((await rows(db, "SELECT mail_off_at FROM users"))[0].mail_off_at, null);
  assert.equal((await rows(db, "SELECT * FROM users")).length, 1);
});

test("сесия: удължава се при ползване, свършва при изход и след 180 дни", async () => {
  const { token } = await finishLogin(db, "ivan@example.com", null, NOW);
  const req = withCookie([`${SESSION_COOKIE}=${token}`]);
  assert.equal((await currentUser(req, db, NOW)).renewed, false);
  assert.equal((await currentUser(req, db, at(100))).renewed, true);
  assert.ok(await currentUser(req, db, at(250)), "удължена на 100-ния ден");
  assert.equal(await currentUser(req, db, at(250 + 181)), null);

  await endSession(db, token);
  assert.equal(await currentUser(req, db, NOW), null);
  assert.equal(await currentUser(request("/garazh"), db, NOW), null);
});

test("защита: чужд произход, грешен имейл, липсваща или повторена ALTCHA", async () => {
  assert.equal((await start({}, { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await start({ email: "не-е-имейл" })).body.error, "invalid_email");
  assert.equal((await start({ altcha: "" })).body.error, "captcha");
  const altcha = await solved();
  assert.equal((await start({ altcha })).status, 200);
  assert.equal((await start({ altcha, email: "drug@example.com" })).body.error, "captcha", "решението важи веднъж");
  assert.equal((await start({ altcha: await solved(at(0, -30)) })).body.error, "captcha", "изтекло решение");
  // клиентският решавач (WebCrypto) дава същия резултат
  const challenge = await (await handleChallenge(request("/api/account/challenge"), env, NOW)).json();
  assert.equal((await start({ altcha: await solveChallenge(challenge), email: "tri@example.com" })).status, 200);
});

test("до 5 кода на час и 10 на ден за имейл, до 10 на час от един IP", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await start()).status, 200);
  assert.equal((await start()).status, 429);
  for (let i = 0; i < 5; i++) assert.equal((await start({}, { now: at(0, 61) })).status, 200);
  assert.equal((await start({}, { now: at(0, 122) })).status, 429, "дневният лимит");

  const ip = nextIp();
  for (let i = 0; i < 10; i++) assert.equal((await start({ email: `u${i}@example.com` }, { ip })).status, 200);
  assert.equal((await start({ email: "oshte@example.com" }, { ip })).status, 429);
});

test("неизпратено писмо се казва на човека", async (t) => {
  t.mock.method(console, "error", () => {});
  email.failWith = "E_DELIVERY_FAILED";
  assert.equal((await start()).body.error, "email_failed");
});

test("изтриване на профила: не остава нищо за имейла", async () => {
  const { user } = await finishLogin(db, "ivan@example.com", { plate: "CB1234AB", gtp: "2027-06-01" }, NOW);
  await start();
  await finishLogin(db, "drug@example.com", { plate: "CB1234AB" }, NOW);
  await deleteAccount(db, user);
  for (const table of ["users", "sessions", "cars", "deadlines", "login_codes"]) {
    const left = JSON.stringify(await rows(db, `SELECT * FROM ${table}`));
    assert.ok(!left.includes("ivan@example.com"), table);
  }
  assert.equal((await rows(db, "SELECT * FROM cars")).length, 1, "колата на другия остава");
  assert.equal((await rows(db, "SELECT * FROM deadlines")).length, 0);
});

test("почистване: стари кодове и сесии, профили, неотваряни 3 години", async () => {
  await start();
  await finishLogin(db, "ivan@example.com", { plate: "CB1234AB" }, NOW);
  let cleaned = await cleanupAccounts(db, at(0, 21));
  assert.deepEqual([cleaned.codes, cleaned.sessions, cleaned.accounts], [1, 0, 0]);
  cleaned = await cleanupAccounts(db, at(181));
  assert.equal(cleaned.sessions, 1);
  assert.equal((await rows(db, "SELECT * FROM users")).length, 1);
  await cleanupAccounts(db, at(3 * 365 + 2));
  assert.equal((await rows(db, "SELECT * FROM users")).length, 0);
  assert.equal((await rows(db, "SELECT * FROM cars")).length, 0);
});

test("подписаният номер на профил не се подправя", async () => {
  const secret = await serverSecret(db);
  const signed = await signUser(secret, 42);
  assert.equal(await readSignedUser(secret, signed), 42);
  assert.equal(await readSignedUser(secret, signed.replace(/^42/, "43")), null);
  for (const bad of [null, "", "42", "42.", `42.${"0".repeat(32)}`, "x".repeat(200)]) assert.equal(await readSignedUser(secret, bad), null);
  for (let i = 0; i < 50; i++) assert.match(newCode(), /^\d{6}$/);
  assert.equal(maskEmail("ivan.petrov@example.com"), "iv…@example.com");
});

test("преди миграция 0002 (или без EMAIL) профилите са изключени: 404, а не грешка", async () => {
  const old = await freshD1("0001");
  try {
    assert.equal(await accountsReady({ DB: old.db, EMAIL: email }), false);
    assert.equal(await accountsReady({ DB: db }), false, "без EMAIL");
    assert.equal(await accountsReady(undefined), false);
    assert.equal(await accountsReady(env), true);
    assert.equal((await handleChallenge(request("/api/account/challenge"), { DB: old.db, EMAIL: email }, NOW)).status, 404);
    assert.equal((await handleStart(request("/api/account/start", { body: { email: "a@example.com" } }), { DB: old.db, EMAIL: email }, NOW)).status, 404);
  } finally {
    await old.dispose();
  }
});

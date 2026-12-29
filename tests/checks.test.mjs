// Четенето на отговорите на трите регистъра. Примерите са реални отговори от
// 29.12.2026 (номерът и сертификатът са сменени) и JSON формата от страницата на ИААА.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFormatedDate, parseVignette, vignetteType } from "../src/lib/checks/vignette.ts";
import { formMoment, parseInsuranceHtml } from "../src/lib/checks/insurance.ts";
import { parseInspection, parseInspectionDate } from "../src/lib/checks/gtp-relay.ts";
import { daysUntil, normalizePlate, prettyPlate } from "../src/lib/checks/types.ts";

const NOW = new Date("2026-12-29T11:00:00Z");

const bgtoll = (vignette = {}) => ({
  vignette: {
    licensePlateNumber: "CB0000AA", country: "BG", exempt: false, vignetteNumber: "26010000000000",
    validityDateFromFormated: "28.01.2026 00:00:00", validityDateFrom: "2026-01-28T00:00:00",
    validityDateToFormated: "27.01.2027 23:59:59", validityDateTo: "2027-01-27T23:59:59",
    price: 49.6, currency: "EUR", status: "Активна", whitelist: false, statusBoolean: true, ...vignette,
  },
  ok: true,
  status: { code: 200, message: "public.ui.ok" },
});

test("винетка: валидна, с вид според срока", () => {
  const r = parseVignette(bgtoll(), NOW);
  assert.deepEqual(r, { found: true, valid: true, validFrom: "2026-01-28T00:00:00", validTo: "2027-01-27T23:59:59", detail: "Годишна винетка" });
});

test("винетка: липсва, изтекла, анулирана, купена предварително, освободена", () => {
  assert.deepEqual(parseVignette({ vignette: null, ok: false, status: { code: 500, message: "public.ui.ok.noVignette" } }, NOW), { found: false });
  assert.equal(parseVignette(bgtoll({ validityDateTo: "2026-12-28T23:59:59" }), NOW).valid, false);
  assert.equal(parseVignette(bgtoll({ status: "Анулирана", statusBoolean: false }), NOW).valid, false, "регистърът решава, не датата");

  const later = parseVignette(bgtoll({ validityDateFrom: "2027-01-03T00:00:00", validityDateTo: "2027-01-09T23:59:59" }), NOW);
  assert.equal(later.valid, false, "още не важи");
  assert.equal(later.startsLater, true);
  assert.equal(later.detail, "Седмична винетка");

  const exempt = parseVignette(bgtoll({ exempt: true }), NOW);
  assert.equal(exempt.valid, true);
  assert.equal(exempt.exempt, true);
});

test("винетка: непознат отговор е грешка, не „няма винетка“", () => {
  for (const bad of [null, {}, { error: "x" }, { vignette: { status: "Активна" } }]) assert.throws(() => parseVignette(bad, NOW));
});

test("винетка: резервният формат на датата е с час", () => {
  assert.equal(parseFormatedDate("27.01.2027 23:59:59", true), "2027-01-27T23:59:59");
  assert.equal(parseFormatedDate("27.01.2027", true), "2027-01-27T23:59:59");
  assert.equal(parseFormatedDate("утре", true), undefined);
  assert.equal(vignetteType("2026-12-30T10:00:00", "2026-12-31T10:00:00"), "Еднодневна винетка");
  assert.equal(vignetteType("2027-01-01T12:00:00", "2027-01-03T23:59:59"), "Уикенд винетка"); // петък–неделя
  assert.equal(vignetteType("2026-10-01T00:00:00", "2026-12-31T23:59:59"), "Тримесечна винетка");
});

test("ГО: застраховател и срок от таблицата; датата във формата е по българско време", () => {
  const html = `<p>има валидна задължителна застраховка "Гражданска отговорност"</p><table class="success-results"><tr><th>Застраховател</th></tr>
    <tr><td><a href="/x">ЗАД Пример</a></td><td> 28.05.2026г. 00:00:00ч.</td><td> 27.05.2027г. 23:59:59ч.</td></tr></table>`;
  assert.deepEqual(parseInsuranceHtml(html), { valid: true, insurer: "ЗАД Пример", validFrom: "2026-05-28T00:00:00", validTo: "2027-05-27T23:59:59" });
  assert.deepEqual(parseInsuranceHtml("<p>няма валидна задължителна застраховка</p>"), { valid: false });

  // 22:30 UTC е 00:30 на следващия ден в София — с UTC питахме за вчера
  assert.deepEqual(formMoment(new Date("2026-12-28T22:30:00Z")), { date: "29/12/2026", time: "00:30" });
  assert.deepEqual(formMoment(new Date("2026-07-01T10:05:00Z")), { date: "01/07/2026", time: "13:05" });
});

test("ГТП: намерен, изтекъл, липсващ преглед, грешен код и грешен номер", () => {
  const found = { rvIdentNum: "WVWZZZ00000000000", nextInspectionDate: "01.06.2027", isValid: true, isPeriodic: true, ecoCategory: null };
  assert.deepEqual(parseInspection(JSON.stringify(found), NOW), { status: "ok", valid: true, validTo: "2027-06-01" });
  assert.deepEqual(parseInspection(JSON.stringify({ ...found, isValid: false, nextInspectionDate: "2026-06-01" }), NOW), {
    status: "ok", valid: false, validTo: "2026-06-01",
  });
  assert.equal(parseInspection(JSON.stringify({ ...found, isPeriodic: false }), NOW).initial, true);

  assert.deepEqual(parseInspection('{"error":"InspectionNotFoundException"}', NOW), { status: "not_found" });
  assert.deepEqual(parseInspection('{"validation":{"stickerNumValid":true,"regNumValid":true,"captchaValid":false}}', NOW), { status: "captcha_error" });
  assert.deepEqual(parseInspection('{"error":"CaptchaMismatchException"}', NOW), { status: "captcha_error" });
  assert.equal(parseInspection('{"error":"RegistrationNumberInvalidException"}', NOW).message, "invalid_plate");
});

test("ГТП: номерът на рамата не излиза от сървъра; непознатото е грешка, не „няма преглед“", (t) => {
  t.mock.method(console, "error", () => {});
  const out = JSON.stringify(parseInspection('{"rvIdentNum":"WVWZZZ00000000000","nextInspectionDate":"01.06.2027","isValid":true}', NOW));
  assert.ok(!out.includes("WVW"));
  assert.equal(parseInspection("<html>Service unavailable</html>", NOW).status, "error");
  assert.equal(parseInspection('{"error":"SomethingNewException"}', NOW).status, "error");
  // непознат формат на датата: резултатът остава, само че без дата
  assert.deepEqual(parseInspection('{"rvIdentNum":"X","nextInspectionDate":"юни 2027","isValid":true}', NOW), { status: "ok", valid: true, validTo: undefined });
});

test("ГТП: датата се чете във всички правдоподобни формати", () => {
  for (const value of ["01.06.2027", "1.6.2027 г.", "2027-06-01", "2027-06-01 00:00:00", { date: "2027-06-01 00:00:00.000000", timezone_type: 3 }]) {
    assert.equal(parseInspectionDate(value), "2027-06-01", JSON.stringify(value));
  }
  for (const value of ["", null, undefined, "45.13.2027", 0]) assert.equal(parseInspectionDate(value), undefined);
});

test("дните се броят по календара в България: днес е 0", () => {
  assert.equal(daysUntil("2026-12-29T23:59:59", NOW), 0);
  assert.equal(daysUntil("2026-12-30T23:59:59", new Date("2026-12-29T22:30:00Z")), 0, "00:30 на 30-и в София");
  assert.equal(daysUntil("2027-01-27T23:59:59", NOW), 29);
  assert.equal(daysUntil("2026-12-27", NOW), -2);
  assert.equal(prettyPlate(normalizePlate("св 1234 ав")), "CB 1234 AB");
});

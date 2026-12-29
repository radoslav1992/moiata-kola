// Редът с резултат: еднакъв в проверката и в гаража. Числото е броят дни, тонът
// сменя цвета при 14 дни, а отказал регистър никога не изглежда като „няма“.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rowHtml, viewFromDeadline, viewFromInspection, viewFromResult } from "../src/lib/checks/result-view.ts";

const NOW = new Date("2026-12-29T09:00:00Z");
const ok = (extra) => ({ kind: "vignette", status: "ok", valid: true, checkedAt: NOW.toISOString(), ...extra });
const view = (r) => viewFromResult(r, NOW);
const row = (extra) => ({ valid_from: null, valid_to: "2027-03-01", source: "register", detail: null, checked_on: "2026-12-29", ...extra });

test("дните се броят по българско време и жълтото започва от 14", () => {
  assert.deepEqual([view(ok({ validTo: "2027-01-13T23:59:59" })).value, view(ok({ validTo: "2027-01-13T23:59:59" })).tone], ["15 дни", "ok"]);
  const soon = view(ok({ validTo: "2027-01-12T23:59:59" }));
  assert.deepEqual([soon.value, soon.tone], ["14 дни", "soon"]);
  assert.match(soon.actionHtml, /vinetka\/kupi/);
  assert.equal(view(ok({ validTo: "2026-12-29T23:59:59" })).value, "днес");
  // 22:30 UTC на 28-и вече е 29 декември в София
  assert.equal(viewFromResult(ok({ validTo: "2026-12-29T23:59:59" }), new Date("2026-12-28T22:30:00Z")).value, "днес");
});

test("липсваща, изтекла, бъдеща и освободена винетка", () => {
  const none = view(ok({ valid: false }));
  assert.deepEqual([none.value, none.tone], ["няма", "bad"]);
  const expired = view(ok({ valid: false, validTo: "2026-12-01T23:59:59" }));
  assert.deepEqual([expired.value, expired.tone], ["изтекла", "bad"]);
  assert.match(expired.noteHtml, /1 декември 2026 г\./);
  const later = view(ok({ valid: false, startsLater: true, validFrom: "2027-01-05T00:00:00", validTo: "2028-01-04T23:59:59" }));
  assert.deepEqual([later.value, later.tone], ["не още", "soon"]);
  assert.equal(view(ok({ exempt: true, validTo: "2028-01-04T23:59:59" })).value, "без такса");
});

test("отказал регистър: „няма връзка“ и нов опит, а не „няма“", () => {
  for (const status of ["manual", "error"]) {
    const v = view({ kind: "insurance", status, officialUrl: "https://example.org/?a=1&b=2", note: "Не отговори.", message: "Не отговори.", checkedAt: "" });
    assert.deepEqual([v.value, v.tone], ["няма връзка", "idle"]);
    assert.match(v.actionHtml, /data-retry="insurance"/);
  }
});

test("ГО на вноски се споменава; ГТП без запис не е „грешка“", () => {
  assert.match(view(ok({ kind: "insurance", validTo: "2027-06-01T23:59:59" })).noteHtml, /на вноски/);
  assert.deepEqual([viewFromInspection(null, NOW).value, viewFromInspection(null, NOW).tone], ["няма", "bad"]);
  assert.equal(viewFromInspection({ valid: true, validTo: "2027-03-01" }, NOW).tone, "ok");
});

test("гараж: казва кога е проверено и чия е датата", () => {
  assert.match(viewFromDeadline("vignette", row(), "2026-12-29").noteHtml, /Проверено днес\./);
  assert.match(viewFromDeadline("vignette", row({ checked_on: "2026-12-20" }), "2026-12-29").noteHtml, /Проверено на 20 декември 2026 г\.$/);
  assert.match(viewFromDeadline("gtp", row({ source: "manual" }), "2026-12-29").noteHtml, /Датата е вписана от вас\./);
  assert.equal(viewFromDeadline("gtp", undefined, "2026-12-29").value, "няма дата");
  assert.equal(viewFromDeadline("go", row({ valid_to: null }), "2026-12-29").tone, "bad");
});

test("текст от регистъра не може да вкара HTML и няма двойни точки", () => {
  const html = rowHtml(view(ok({ kind: "insurance", validTo: "2027-06-01T23:59:59", detail: `ЗАД "Х" <script>` })));
  assert.ok(!html.includes("<script>"));
  for (const v of [view(ok({ validTo: "2027-01-02T23:59:59" })), viewFromDeadline("go", row(), "2026-12-29")]) {
    assert.ok(!v.noteHtml.includes(".."), v.noteHtml);
  }
});

// Писмата (код за вход и напомняне), редът с резултат и връзката „какво да направя
// сега“. Писмото казва откъде е датата, има спиране с едно натискане, а разкритието
// за партньорска връзка се появява само когато е зададен партньорски URL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loginEmail, reminderEmail } from "../src/lib/reminders/email.ts";
import { RENEW_LINKS, renewLink } from "../src/data/renew-links.ts";
import { renewCtaHtml } from "../src/lib/checks/renew-cta.ts";

const USER = "7.c2lnbmF0dXJl";
const item = (kind, extra = {}) => ({ kind, plate: "CB1234AB", label: null, validTo: "2027-03-12", checkedOn: "2027-02-20", daysLeft: 14, state: "confirmed", ...extra });
const mailFor = (items, renewLinks) => reminderEmail({ items: [items].flat(), signedUser: USER, renewLinks });
const withPartner = (kind) => ({
  ...RENEW_LINKS,
  [kind]: { ...RENEW_LINKS[kind], partnerUrl: "https://partner.example/buy?ref=ponomer", partnerName: "Партньор ООД" },
});

test("кодът за вход: в темата, разделен за четене, с връзка и срок", () => {
  const mail = loginEmail({ code: "048213", link: "link-0123456789", plate: "CB1234AB" });
  assert.equal(mail.subject, "048213 е кодът ви за По номер");
  assert.ok(mail.html.includes(">048 213<"));
  for (const part of [mail.text, mail.html]) {
    assert.ok(part.includes("https://ponomer.com/vhod?t=link-0123456789"));
    assert.match(part, /да включим напомнянията за CB 1234 AB\./);
    assert.match(part, /важи 20 минути и работи веднъж/);
    assert.match(part, /Ако не сте искали код, не правете нищо/);
  }
  assert.equal(mail.headers, undefined, "писмото с код не е абонамент");
});

test("всяко напомняне: текст и HTML, връзка към гаража, спиране с едно натискане", () => {
  const states = ["confirmed", "missing", "unverified", "manual"];
  for (const kind of ["vignette", "go", "gtp"]) {
    for (const state of states) {
      const mail = mailFor(item(kind, { state, daysLeft: 3 }));
      assert.ok(mail.subject.length > 10 && mail.subject.length < 100, mail.subject);
      for (const part of [mail.text, mail.html]) {
        assert.ok(part.includes("https://ponomer.com/garazh"));
        assert.ok(part.includes(`https://ponomer.com/napomnyane/otpisvane?u=${USER}`));
        assert.match(part, /Сайтът е неофициален/);
        assert.ok(!/undefined|null|NaN|\[object/.test(part), `${kind} ${state}`);
        assert.ok(!part.includes(".."), `двойна точка: ${kind} ${state}`);
      }
      assert.match(mail.html, /^<!doctype html>/);
      assert.equal(mail.headers["List-Unsubscribe"], `<https://ponomer.com/napomnyane/otpisvane?u=${USER}>`);
      assert.equal(mail.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    }
  }
});

test("писмото казва какво, кога и според коя справка", () => {
  const vignette = mailFor(item("vignette"));
  assert.equal(vignette.subject, "Винетката на CB 1234 AB изтича след 14 дни");
  for (const part of [vignette.text, vignette.html]) {
    assert.match(part, /12 март 2027 г\./);
    assert.match(part, /Проверихме днес: БГ ТОЛ показва същата дата\./);
    assert.ok(part.includes("https://ponomer.com/vinetka/kupi"));
  }
  const go = mailFor(item("go", { daysLeft: 1 }));
  assert.equal(go.subject, "Гражданската отговорност на CB 1234 AB изтича утре");
  assert.match(go.text, /няма нова полица за след тази дата/);
  assert.match(mailFor(item("vignette", { state: "unverified" })).text, /не отговори, затова датата е от справката на 20 февруари 2027 г\./);
  const missing = mailFor(item("vignette", { state: "missing" }));
  assert.equal(missing.subject, "Винетката на CB 1234 AB не се вижда в БГ ТОЛ");
  assert.ok(!/изтича/.test(missing.text));
  assert.match(missing.text, /По последната справка важеше до 12 март 2027 г\./);
  assert.match(mailFor(item("gtp", { state: "manual" })).text, /ИААА иска код от картинка, затова не можем да проверим сами/);
});

test("няколко срока в едно писмо: най-близкият е първи, имената на колите личат", () => {
  const two = mailFor([item("vignette", { daysLeft: 14 }), item("go", { daysLeft: 3, plate: "PB5678KT", label: "На мама" })]);
  assert.equal(two.subject, "Изтичат 2 срока за 2 коли, първият след 3 дни");
  assert.ok(two.text.indexOf("PB 5678 KT (На мама)") < two.text.indexOf("CB 1234 AB"));
  assert.equal(mailFor([item("vignette"), item("go")]).subject, "Изтичат 2 срока за CB 1234 AB, първият след 14 дни");
});

test("името на колата се екранира в HTML-а", () => {
  const mail = mailFor(item("vignette", { label: `<img src=x onerror="1">` }));
  assert.ok(!mail.html.includes("<img"));
  assert.ok(mail.html.includes("&lt;img"));
});

test("по подразбиране няма партньорски връзки и няма разкритие", () => {
  for (const kind of ["vignette", "gtp", "go"]) {
    const link = renewLink(kind);
    assert.equal(link.partner, false);
    assert.equal(link.disclosure, null);
    assert.ok(link.href.startsWith("/"), "целта е страница на сайта");
    const mail = mailFor(item(kind));
    assert.ok(!/партньорска|sponsored/.test(mail.text + mail.html), kind);
  }
  for (const kind of ["vignette", "insurance", "inspection"]) assert.ok(!/партньорска|sponsored|target=/.test(renewCtaHtml(kind)));
  assert.equal(renewCtaHtml("vignette"), '<a href="/vinetka/kupi" class="sign-link">Купи винетка онлайн</a>');
});

test("зададен партньорски URL: разкритието е и в писмото, и под резултата", () => {
  const disclosure = "Връзката е партньорска: при покупка през нея получаваме комисиона от Партньор ООД.";
  const mail = mailFor(item("vignette"), withPartner("vignette"));
  for (const part of [mail.text, mail.html]) {
    assert.ok(part.includes("https://partner.example/buy?ref=ponomer"));
    assert.ok(part.includes(disclosure));
  }
  assert.match(mail.html, /rel="sponsored nofollow noopener"/);
  assert.ok(!mail.text.includes("https://ponomer.com/vinetka/kupi"));

  // партньор само за винетки не променя писмата за ГТП и ГО
  const other = mailFor(item("gtp"), withPartner("vignette"));
  assert.ok(!/партньорска|partner\.example/.test(other.text + other.html));

  const row = renewCtaHtml("insurance", withPartner("go"));
  assert.match(row, /href="https:\/\/partner\.example\/buy\?ref=ponomer"/);
  assert.match(row, /rel="sponsored nofollow noopener"/);
  assert.ok(row.includes(disclosure));

  // без име на партньора се изписва домейнът му
  const unnamed = { ...RENEW_LINKS, gtp: { ...RENEW_LINKS.gtp, partnerUrl: "https://www.punkt.example/x", partnerName: "" } };
  assert.match(renewLink("gtp", unnamed).disclosure, /комисиона от punkt\.example\.$/);
});

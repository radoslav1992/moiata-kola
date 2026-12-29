/**
 * Редът за технически преглед в браузъра: показва картинката с код на ИААА,
 * човекът я преписва, а резултатът излиза на същото място. Ползва се от
 * комбинираната проверка, от /gtp/proverka и от гаража.
 */
import { offerFollow } from "../reminders/follow-client.ts";
import { REMINDERS_HEADER } from "../reminders/types.ts";
import { esc, ROW_NAMES, rowHtml, viewFromInspection } from "./result-view.ts";

type GtpResponse =
  | { status: "ok"; valid: boolean; validTo?: string; initial?: boolean; saved?: boolean }
  | { status: "captcha_error" }
  | { status: "not_found" }
  | { status: "error"; message?: string };

const CODE_LENGTH = 4;

const head = (value: string) =>
  `<div class="sign-line"><h3 class="sign-name">${ROW_NAMES.inspection}</h3><p class="sign-value is-idle">${value}</p></div>`;

const captchaHtml = (image: string, error: string) => `
  ${head("иска код")}
  <form class="mt-2" novalidate>
    <label class="block" for="gtp-code">Препишете 4-те знака от картинката. ИААА ги иска за всяка справка.</label>
    <div class="mt-2 flex flex-wrap items-stretch gap-2">
      <img alt="Код от ИААА" class="h-14 w-26 rounded-lg bg-white object-fill" src="${image}" />
      <input id="gtp-code" name="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="${CODE_LENGTH}"
        class="field h-14 max-w-32 text-center font-road text-2xl font-bold tracking-[0.15em] uppercase" />
      <button type="submit" class="btn-sign min-h-14 flex-1 sm:flex-none">Провери прегледа</button>
    </div>
    <p class="mt-2 rounded-md bg-bad px-3 py-2 font-semibold" role="alert" data-error ${error ? "" : "hidden"}>${esc(error)}</p>
    <button type="button" class="sign-link mt-3" data-new-code>Не се чете, дай друга картинка</button>
  </form>`;

const failHtml = (note: string, officialUrl: string) => `
  ${head("няма връзка")}
  <p class="sign-note">${esc(note)}</p>
  <div class="mt-2">
    <button type="button" class="sign-link" data-new-code>Опитай пак</button>
    <a class="sign-link ml-5" href="${esc(officialUrl)}" target="_blank" rel="nofollow noopener" data-official>Официална проверка</a>
  </div>`;

/** Стартира справката за ГТП в `container` за вече валидиран номер `plate`. */
export function mountGtp(
  container: HTMLElement,
  plate: string,
  officialUrl: string,
  opts: { focus?: boolean; onResult?: (saved: boolean) => void } = {},
): void {
  void load("", !!opts.focus);

  function show(html: string) {
    container.classList.remove("sign-wait");
    container.innerHTML = html;
    container.querySelector("[data-new-code]")?.addEventListener("click", () => void load("", true));
  }

  async function load(error: string, focus: boolean) {
    container.classList.add("sign-wait");
    if (!container.firstElementChild) container.innerHTML = `${head("")}<p class="sign-note">Взимам картинката с код от ИААА…</p>`;
    try {
      const res = await fetch("/api/gtp/captcha");
      if (!res.ok) throw new Error(String(res.status));
      const { session, image } = (await res.json()) as { session: string; image: string };
      show(captchaHtml(image, error));
      const form = container.querySelector("form")!;
      const input = form.querySelector("input")!;
      if (focus) input.focus();
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        void submit(session, input.value.trim());
      });
    } catch {
      show(failHtml("ИААА не отговаря в момента. Опитайте пак или проверете направо в официалната система.", officialUrl));
    }
  }

  async function submit(session: string, captcha: string) {
    if (captcha.length !== CODE_LENGTH) {
      const el = container.querySelector<HTMLElement>("[data-error]")!;
      el.textContent = "Кодът е точно 4 знака.";
      el.hidden = false;
      container.querySelector("input")!.focus();
      return;
    }
    const button = container.querySelector<HTMLButtonElement>("button[type=submit]")!;
    button.disabled = true;
    button.textContent = "Проверявам…";
    try {
      const res = await fetch("/api/gtp/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session, plate, captcha }),
      });
      const r = (await res.json()) as GtpResponse;
      if (r.status === "captcha_error") return void load("Кодът не съвпадна. Ето нова картинка.", true);
      if (r.status !== "ok" && r.status !== "not_found") throw new Error("unavailable");

      const found = r.status === "ok" ? r : null;
      // Самият контейнер е редът, затова взимаме само съдържанието му
      const row = document.createElement("div");
      row.innerHTML = rowHtml(viewFromInspection(found));
      container.replaceChildren(...row.firstElementChild!.childNodes);
      if (res.headers.get(REMINDERS_HEADER) === "on") offerFollow(plate, found?.valid ? found.validTo : undefined);
      opts.onResult?.(!!found?.saved);
    } catch {
      show(failHtml("Справката не мина. Опитайте пак след малко.", officialUrl));
    }
  }
}

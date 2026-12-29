/**
 * Формата за вход в браузъра: имейл → код от писмото → гаражът. Без парола.
 * Ползва се под резултатите от проверките и на /napomnyane.
 */
import { esc } from "../checks/result-view.ts";
import { solveChallenge, type AltchaChallenge } from "./crypto.ts";

interface SigninOptions {
  /** Колата, която да влезе в гаража след входа */
  extra?: () => { plate?: string; gtp?: string };
  /** Съобщение за грешка от полетата извън формата или null */
  check?: () => string | null;
}

const emailStep = `
  <form novalidate data-step="email">
    <label class="font-bold" for="signin-email">Имейл</label>
    <div class="mt-1.5 flex flex-col gap-2 sm:flex-row">
      <input id="signin-email" name="email" type="email" inputmode="email" autocomplete="email" required class="field" />
      <button type="submit" class="btn-primary shrink-0">Изпрати ми код</button>
    </div>
    <p class="mt-2 font-semibold text-bad" role="alert" data-error hidden></p>
    <p class="mt-3 text-base text-ink-soft">Пазим имейла и номерата само за напомнянията. Изтривате ги с един бутон. <a class="link" href="/poveritelnost#napomnyaniya">Какво пазим</a></p>
  </form>`;

const codeStep = (email: string) => `
  <form novalidate data-step="code">
    <label class="font-bold" for="signin-code">Код от писмото</label>
    <p class="text-ink-soft">Пратихме го на ${esc(email)}. Ако го няма до минута, вижте и в спама.</p>
    <div class="mt-1.5 flex flex-col gap-2 sm:flex-row">
      <input id="signin-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000 000" required
        class="field max-w-52 text-center font-road text-2xl font-bold tracking-[0.12em]" />
      <button type="submit" class="btn-primary shrink-0">Влез</button>
    </div>
    <p class="mt-2 font-semibold text-bad" role="alert" data-error hidden></p>
    <button type="button" class="link mt-3" data-back>Смени имейла или поискай нов код</button>
  </form>`;

async function post(path: string, body: unknown): Promise<{ ok: boolean; data: Record<string, string> }> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: res.ok, data: (await res.json()) as Record<string, string> };
}

export function mountSignin(container: HTMLElement, { extra, check }: SigninOptions = {}): void {
  let email = "";
  showEmail(false);

  function showError(message: string) {
    const el = container.querySelector<HTMLElement>("[data-error]")!;
    el.textContent = message;
    el.hidden = false;
  }

  /** Пуска работата на бутона; при мрежова грешка казва какво да се направи. */
  async function busy(label: string, work: () => Promise<void>) {
    const button = container.querySelector<HTMLButtonElement>("button[type=submit]")!;
    const idle = button.textContent;
    container.querySelector<HTMLElement>("[data-error]")!.hidden = true;
    button.disabled = true;
    button.textContent = label;
    try {
      await work();
    } catch {
      showError("Връзката прекъсна. Опитайте пак.");
    } finally {
      button.disabled = false;
      button.textContent = idle;
    }
  }

  function showEmail(focus: boolean) {
    container.innerHTML = emailStep;
    const form = container.querySelector("form")!;
    const input = form.querySelector("input")!;
    input.value = email;
    if (focus) input.focus();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      email = input.value.trim();
      const problem = check?.();
      if (problem) return showError(problem);
      if (!input.checkValidity()) return showError("Въведете имейл, например ivan@example.com.");
      void busy("Изпращам…", async () => {
        const res = await fetch("/api/account/challenge");
        const challenge = (await res.json()) as AltchaChallenge & { message?: string };
        if (!res.ok) return showError(challenge.message ?? "Входът не е достъпен в момента.");
        const { ok, data } = await post("/api/account/start", { email, altcha: await solveChallenge(challenge), ...extra?.() });
        if (!ok) return showError(data.message ?? "Писмото не тръгна. Опитайте пак.");
        showCode(data.flow!);
      });
    });
  }

  function showCode(flow: string) {
    container.innerHTML = codeStep(email);
    const form = container.querySelector("form")!;
    const input = form.querySelector("input")!;
    input.focus();
    form.querySelector("[data-back]")!.addEventListener("click", () => showEmail(true));
    const digits = () => input.value.replace(/\D/g, "");
    let sending = false;
    const submit = () => {
      if (sending) return;
      if (digits().length !== 6) return showError("Кодът е от 6 цифри.");
      sending = true;
      void busy("Влизам…", async () => {
        const { ok, data } = await post("/api/account/verify", { flow, code: digits() });
        if (ok) return location.assign(data.next!);
        showError(data.message ?? "Кодът не мина. Опитайте пак.");
        input.select();
      }).finally(() => (sending = false));
    };
    // Шестата цифра (или поставен код) праща сама
    input.addEventListener("input", () => {
      if (digits().length === 6) submit();
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      submit();
    });
  }
}

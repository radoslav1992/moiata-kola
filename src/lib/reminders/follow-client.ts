/**
 * Предложението под резултатите: „Да ви пишем ли, преди да изтекат?“. Появява
 * се едва след проверка и само ако профилите са включени на сървъра.
 *
 *   влязъл потребител → един бутон, който добавя колата в гаража;
 *   останалите        → имейл и код на място (signin-client.ts).
 */
import { prettyPlate } from "../checks/types.ts";
import { HINT_COOKIE } from "./cookies.ts";
import { mountSignin } from "./signin-client.ts";

let current: { plate: string; gtp?: string } | null = null;

const box = () => document.querySelector<HTMLElement>("[data-follow]");
const signedIn = () => document.cookie.split("; ").some((c) => c.startsWith(`${HINT_COOKIE}=`));

export function resetFollow(): void {
  current = null;
  const el = box();
  if (!el) return;
  el.hidden = true;
  el.replaceChildren();
}

/** Може да се извика няколко пъти за една проверка; ГТП допълва датата си, без да трие написаното. */
export function offerFollow(plate: string, gtp?: string): void {
  const el = box();
  if (!el) return;
  if (current?.plate === plate) {
    if (gtp) {
      current.gtp = gtp;
      const field = el.querySelector<HTMLInputElement>("input[name=gtp]");
      if (field) field.value = gtp;
    }
    return;
  }
  const follow = (current = { plate, gtp });
  const name = prettyPlate(plate);
  el.hidden = false;

  if (signedIn()) {
    el.innerHTML = `
      <form method="post" action="/garazh" class="subplate flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <input type="hidden" name="action" value="add" />
        <input type="hidden" name="plate" value="${plate}" />
        <input type="hidden" name="gtp" value="${gtp ?? ""}" />
        <p><strong class="font-road text-2xl leading-tight">${name} в гаража</strong><br />Пишем ви 14 и 3 дни преди всеки срок.</p>
        <button type="submit" class="btn-primary shrink-0">Добави колата</button>
      </form>`;
    return;
  }

  el.innerHTML = `
    <div class="subplate">
      <h2>Да ви пишем ли, преди да изтекат?</h2>
      <p class="mt-2">Изпращаме имейл 14 и 3 дни преди всеки срок на <strong class="whitespace-nowrap">${name}</strong>. Безплатно е и без парола.</p>
      <div class="mt-4" data-signin></div>
    </div>`;
  mountSignin(el.querySelector<HTMLElement>("[data-signin]")!, {
    extra: () => ({ plate: follow.plate, gtp: follow.gtp }),
  });
}

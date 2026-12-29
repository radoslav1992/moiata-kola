/**
 * Формите в гаража (/garazh). Всяка промяна е обикновен POST с поле `action` и
 * завършва с пренасочване, така че страницата работи и без JavaScript, а
 * презареждането не повтаря действието.
 */
import { isValidBgPlate, normalizePlate } from "../checks/types.ts";
import { clientIp, isRateLimited } from "../checks/rate-limit.ts";
import { clearedCookies, currentUser, deleteAccount, endSession, setMail } from "./accounts.ts";
import { sameOrigin } from "./api.ts";
import { sofiaDate } from "./dates.ts";
import { addCar, cleanLabel, findCar, MAX_CARS, parseManualDate, refreshCar, removeCar, REGISTERS, saveDeadline, setLabel, type Registers } from "./garage.ts";
import type { D1Like } from "./types.ts";

/** Съобщенията след действие: /garazh?n=<ключ> */
export const NOTICES: Record<string, { text: string; bad?: boolean }> = {
  dobavena: { text: "Колата е в гаража." },
  palen: { text: `В гаража има място за ${MAX_CARS} коли. Махнете някоя, за да добавите нова.`, bad: true },
  nomer: { text: "Този номер не прилича на български. Въведете го като на табелата, например CB 1234 AB.", bad: true },
  data: { text: "Датата не е записана. Проверете деня и годината.", bad: true },
  zapazeno: { text: "Записано." },
  mahnata: { text: "Колата и сроковете ѝ са изтрити." },
  registar: { text: "Един от регистрите не отговори. Опитайте пак след малко.", bad: true },
  chesto: { text: "Твърде много проверки наведнъж. Изчакайте минута.", bad: true },
  pismada: { text: "Напомнянията са включени." },
  pismane: { text: "Напомнянията са спрени. Сроковете остават тук." },
};

export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export async function garagePost(request: Request, db: D1Like, now = new Date(), registers: Registers = REGISTERS): Promise<Response> {
  if (!sameOrigin(request)) return new Response("Заявката беше отхвърлена.", { status: 403 });
  const session = await currentUser(request, db, now);
  if (!session) return redirect("/napomnyane", clearedCookies());
  const { user, token } = session;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response("Невалидна заявка.", { status: 400 });
  }
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  const back = (notice: string, carId?: number) => redirect(`/garazh?n=${notice}${carId ? `#kola-${carId}` : ""}`);

  switch (field("action")) {
    case "add": {
      const plate = normalizePlate(field("plate"));
      if (!isValidBgPlate(plate)) return back("nomer");
      const car = await addCar(db, user.id, plate, now);
      if (!car) return back("palen");
      const gtp = parseManualDate(field("gtp"), sofiaDate(now));
      if (gtp) await saveDeadline(db, car.id, { kind: "gtp", validTo: gtp, source: "manual" }, now);
      return back("dobavena", car.id);
    }
    case "logout":
      await endSession(db, token);
      return redirect("/", clearedCookies());
    case "delete":
      await deleteAccount(db, user);
      return redirect("/napomnyane?iztrit=1", clearedCookies());
    case "mail-on":
    case "mail-off": {
      const on = field("action") === "mail-on";
      await setMail(db, user.id, on, now);
      return back(on ? "pismada" : "pismane");
    }
  }

  // Останалите действия са върху кола от гаража на този потребител
  const car = await findCar(db, user.id, field("car"));
  if (!car) return redirect("/garazh");
  switch (field("action")) {
    case "refresh": {
      if (isRateLimited(clientIp(request))) return back("chesto", car.id);
      const { failed } = await refreshCar(db, car, now, registers);
      return failed.length ? back("registar", car.id) : redirect(`/garazh#kola-${car.id}`);
    }
    case "gtp-date": {
      const date = parseManualDate(field("date"), sofiaDate(now));
      if (!date) return back("data", car.id);
      await saveDeadline(db, car.id, { kind: "gtp", validTo: date, source: "manual" }, now);
      return back("zapazeno", car.id);
    }
    case "label":
      await setLabel(db, user.id, car.id, cleanLabel(field("label")));
      return back("zapazeno", car.id);
    case "remove":
      await removeCar(db, user.id, car.id);
      return back("mahnata");
  }
  return redirect("/garazh");
}

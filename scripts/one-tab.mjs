/**
 * 🔥 Cinema — одна вкладка на учётную запись.
 *
 * Пакет для ГМа сервер отдаёт всем его вкладкам разом. Вещь выдали бы обе, поэтому
 * отвечает одна — открытая последней; закрыли её — очередь прежней. Замок браузера
 * (Web Locks) есть только по https и на localhost: без него отвечает каждая.
 */

let mine = false;

async function hold(name, steal) {
  try {
    await navigator.locks.request(name, { steal }, () => {
      mine = true;
      return new Promise(() => {}); // держим, пока вкладка открыта
    });
  } catch (e) {
    mine = e?.name !== "AbortError"; // AbortError — замок забрала новая вкладка
    if (!mine) hold(name, false);
  }
}

/** Звать один раз, когда известны мир и пользователь. */
export function claimTab() {
  if (navigator.locks) hold(`burn-cinema.${game.world.id}.${game.user.id}`, true);
  else mine = true;
}

export const isMainTab = () => mine;

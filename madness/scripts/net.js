/**
 * Сетевой слой «Восприятия безумия» поверх game.socket (общий канал
 * контейнера module.burn-cinema). Наши сообщения помечены scope="madness",
 * остальные подписчики канала их игнорируют.
 *
 * Постоянное состояние (колода, удержание, сила фона, музыка, стоп) живёт
 * в настройках и флаге User — сокет нужен только для мгновенного:
 *   ГМ   -> цель : "flash"   payload = { visionId, ms } — вспышка видения
 *   ГМ   -> цель : "clear"   оборвать идущие вспышки (userId null — у всех)
 *   ГМ   -> все  : "ping"    «пришлите статус» (ГМ открыл панель)
 *   цель -> ГМ   : "status"  телеметрия для индикатора в панели
 *
 * Адресация: сообщение несёт userId; клиенты с другим game.user.id его
 * игнорируют. Модульный сокет доставляет сообщение всем, так что секрета
 * в нём нет — это осознанно (см. решение «Безумие как колода видений»).
 */

import { SOCKET, SCOPE } from "./constants.js";

const handlers = new Map(); // action -> fn(msg)

export function onAction(action, fn) {
  handlers.set(action, fn);
}

/** Отправить сообщение. userId — адресат команды ГМ или автор отчёта цели. */
export function emit(action, userId, payload = {}) {
  game.socket.emit(SOCKET, { scope: SCOPE, action, userId, payload, from: game.user.id });
}

/** Разослать команду и, если ГМ сам себе адресат, выполнить локально:
 *  game.socket не доставляет отправителю его же сообщение. */
export function dispatch(action, userId, payload = {}) {
  emit(action, userId, payload);
  if (!userId || game.user.id === userId) {
    handlers.get(action)?.({ scope: SCOPE, action, userId, payload, from: game.user.id });
  }
}

/** Команды, которые вправе слать только ГМ. Остальное (status) — только о себе. */
const GM_ONLY = new Set(["flash", "clear", "ping"]);

// До ready: пакеты, пришедшие во время загрузки, ядро повторит — слушатель должен уже стоять.
Hooks.once("setup", () => {
  // Отправителя называет сервер (второй аргумент), полю from из пакета не верим.
  game.socket.on(SOCKET, (msg, senderId) => {
    if (!game.ready || msg?.scope !== SCOPE) return;
    const sender = game.users.get(senderId);
    if (!sender) return;
    if (GM_ONLY.has(msg.action) ? !sender.isGM : (!sender.isGM && msg.userId !== senderId)) return;
    handlers.get(msg.action)?.({ ...msg, from: senderId });
  });
});

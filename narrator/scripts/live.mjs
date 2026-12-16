/** Нарратор: что сейчас на экранах. ГМ показывает и убирает, игроки принимают. */

import { afterCue, hasContent, normalizeCue, timing } from "./logic.mjs";
import { hideAll, showCue } from "./screen.mjs";
import * as store from "./store.mjs";

const CHANNEL = "module.burn-cinema"; // единый канал контейнера
/** Столько ждём, пока картинка или видео загрузятся у всех: потом старт разом, по часам сервера. */
const MEDIA_LEAD = 2000;

/** Показанное этим ГМом: для пометки в окне и для игрока, который зашёл посреди показа. */
let live = [];
let timer = null;
let notify = () => {};

/** Окно узнаёт, что надпись появилась, вышла или убрана. */
export const onLiveChange = (fn) => { notify = fn; };

const alive = () => (live = live.filter((l) => l.until > Date.now()));
const everyone = (cue) => !cue.to.length;

function changed() {
  clearTimeout(timer);
  const next = Math.min(...alive().map((l) => l.until));
  if (next < Infinity) timer = setTimeout(changed, next - Date.now() + 50);
  notify();
}

/** Надпись, которую видят прямо сейчас (последняя). */
export const liveCue = () => alive().at(-1)?.cue ?? null;

/** Показать надпись. false — показывать нечего. */
export function sendCue(raw) {
  const cue = normalizeCue(raw);
  if (!hasContent(cue)) { ui.notifications.warn(game.i18n.localize("NARRATOR.EnterText")); return false; }
  // Надпись сменяет прежнюю только у тех, кому послана.
  if (!cue.over) live = live.filter((l) => !everyone(cue) && (everyone(l.cue) || l.cue.to.some((id) => !cue.to.includes(id))));
  const lead = cue.media.src ? MEDIA_LEAD : 0, start = game.time.serverTime + lead;
  live.push({ cue, start, until: Date.now() + lead + timing(cue).total });
  game.socket.emit(CHANNEL, { type: "narrator.show", cue, start }, everyone(cue) ? {} : { recipients: cue.to });
  showCue(cue, { start }); // своё сообщение ГМу не приходит
  changed();
  return true;
}

/** Показать надпись сценария и отметить её. Возвращает id той, что идёт следом. */
export function sendScriptCue(scriptId, cue) {
  if (!sendCue(cue)) return cue.id;
  store.update((d) => {
    const c = d.scripts.find((s) => s.id === scriptId)?.cues.find((x) => x.id === cue.id);
    if (c) c.shown = true;
  });
  return afterCue(store.data.scripts.find((s) => s.id === scriptId)?.cues ?? [], cue.id);
}

/** Убрать всё и у всех. */
export function clearScreens() {
  game.socket.emit(CHANNEL, { type: "narrator.hide" });
  live = [];
  hideAll();
  changed();
}

/** Игрок вошёл: спросить, нет ли на экране надписи. */
export const sayHello = () => game.socket.emit(CHANNEL, { type: "narrator.hello" });

/** @param {() => void} storeChanged — сценарии переписал другой ГМ */
export function listen(storeChanged) {
  game.socket.on(CHANNEL, (msg, senderId) => { // senderId подставляет сервер
    if (!game.ready || typeof msg?.type !== "string") return; // пришедшее во время загрузки ядро повторит
    const fromGM = game.users.get(senderId)?.isGM;
    switch (msg.type) {
      case "narrator.hello":
        if (game.user.isGM) alive().filter((l) => everyone(l.cue) || l.cue.to.includes(senderId)).forEach((l, i) => {
          const rest = l.until === Infinity ? null : l.until - Date.now();
          game.socket.emit(CHANNEL, { type: "narrator.show", cue: { ...l.cue, over: i > 0 }, rest, start: l.start }, { recipients: [senderId] });
        });
        break;
      case "narrator.show": {
        if (!fromGM) return;
        const cue = normalizeCue(msg.cue);
        const start = Number.isFinite(msg.start) ? msg.start : game.time.serverTime;
        if (!cue.to.length || cue.to.includes(game.user.id)) showCue(cue, "rest" in msg ? { rest: msg.rest, start } : { start });
        break;
      }
      case "narrator.hide":
        if (!fromGM) return;
        hideAll();
        live = [];
        changed();
        break;
      case "narrator.changed":
        if (fromGM && game.user.isGM) storeChanged();
    }
  });
}

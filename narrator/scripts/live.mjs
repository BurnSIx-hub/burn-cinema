/** Нарратор: что сейчас на экранах. ГМ показывает и убирает, игроки принимают. */

import { afterCue, batchPlan, hasContent, normalizeCue, timing } from "./logic.mjs";
import { hideAll, showCue } from "./screen.mjs";
import { preload } from "./preload.mjs";
import * as store from "./store.mjs";

const CHANNEL = "module.burn-cinema"; // единый канал контейнера
/** Столько ждём, пока картинка или видео загрузятся у всех: потом старт разом, по часам сервера. */
const MEDIA_LEAD = 2000;
/** У всех адресатов файл уже скачан заранее: ждать почти нечего. */
const READY_LEAD = 400;

/** Показанное этим ГМом: для пометки в окне и для игрока, который зашёл посреди показа. */
let live = [];
let timer = null;
let notify = () => {};

/** Окно узнаёт, что надпись появилась, вышла или убрана. */
export const onLiveChange = (fn) => { notify = fn; };

/* ───────────── Заранее ───────────── */

/** Что Мастер просил скачать заранее: свои ближайшие (auto) и весь сценарий кнопкой (manual). src → кому ([] — всем). */
const want = { auto: new Map(), manual: new Map() };
/** Что у кого скачано: userId → src → {state, pct}. Других состояний от игрока не принимаем. */
const STATES = new Set(["ready", "loading", "wait", "error", "big", "full"]);
const ready = new Map();
let readyNotify = () => {};
export const onReadyChange = (fn) => { readyNotify = fn; };

const players = () => game.users.filter((u) => !u.isGM && u.active);
const gmIds = () => game.users.filter((u) => u.isGM && u.active).map((u) => u.id);

/** Список файлов для игрока: только те, что ему и покажут. */
function wantedBy(userId) {
  const out = new Set();
  for (const map of [want.auto, want.manual]) for (const [src, to] of map) if (!to.length || to.includes(userId)) out.add(src);
  return [...out];
}

function sendWanted(userId) {
  const srcs = wantedBy(userId);
  if (srcs.length) game.socket.emit(CHANNEL, { type: "narrator.preload", srcs }, { recipients: [userId] });
}

/**
 * Скачать заранее у игроков. kind: "auto" — ближайшие, заменяют прежние ближайшие; "manual" — добавить.
 * @param {{src: string, to: string[]}[]} list
 */
export function preloadFor(list, kind = "auto") {
  if (!game.user.isGM) return;
  const map = want[kind];
  const before = JSON.stringify([...map]);
  if (kind === "auto") map.clear();
  for (const { src, to } of list) {
    if (!src) continue;
    const had = map.get(src);
    map.set(src, had && (!had.length || !to.length) ? [] : [...new Set([...(had ?? []), ...to])]);
  }
  // тот же список — не слать заново, если только у кого-то не сорвалось: тогда пусть попробует ещё раз
  const failed = [...map.keys()].some((src) => [...ready.values()].some((m) => ["error", "full"].includes(m.get(src)?.state)));
  if (kind === "auto" && !failed && JSON.stringify([...map]) === before) return;
  for (const u of players()) sendWanted(u.id);
  preload([...want.auto.keys(), ...want.manual.keys()]); // и у себя: свой экран тоже показывает
}

/** У кого из адресатов файл готов. [{user, state, pct}], state: ready | loading | error | big | wait */
export function readiness(src, to) {
  return players().filter((u) => !to.length || to.includes(u.id)).map((u) => {
    const s = ready.get(u.id)?.get(src);
    return { user: u, state: s?.state ?? "wait", pct: s?.pct ?? 0 };
  });
}

const alive = () => (live = live.filter((l) => l.until > Date.now()));
const everyone = (cue) => !cue.to.length;

/**
 * Новая надпись убрала прежние у ids (all — у всех). Прежняя остаётся, пока её видит ещё кто-то,
 * но тем, у кого её убрали, при возвращении она уже не приходит (gone).
 */
function wipe(ids, all) {
  live = live.filter((l) => {
    if (all) return false;
    l.gone = new Set([...(l.gone ?? []), ...ids]);
    return everyone(l.cue) || l.cue.to.some((id) => !l.gone.has(id));
  });
}

function changed() {
  clearTimeout(timer);
  const next = Math.min(...alive().map((l) => l.until));
  if (next < Infinity) timer = setTimeout(changed, next - Date.now() + 50);
  notify();
}

/** Кто сейчас что-то видит: null — никто, [] — все. */
export function liveTo() {
  const list = alive();
  if (!list.length) return null;
  return list.some((l) => everyone(l.cue)) ? [] : [...new Set(list.flatMap((l) => l.cue.to))];
}

/** Когда начать: картинке и видео нужно время дойти до всех, если их не скачали заранее. */
function startAt(cues) {
  const media = cues.filter((c) => c.media.src);
  const lead = !media.length ? 0 : media.every((c) => readiness(c.media.src, c.to).every((r) => r.state === "ready")) ? READY_LEAD : MEDIA_LEAD;
  return { lead, start: game.time.serverTime + lead };
}

/** Показать надпись. false — показывать нечего. */
export function sendCue(raw) {
  const cue = normalizeCue(raw);
  if (!hasContent(cue)) { ui.notifications.warn(game.i18n.localize("NARRATOR.EnterText")); return false; }
  // Надпись сменяет прежнюю только у тех, кому послана.
  if (!cue.over) wipe(cue.to, everyone(cue));
  const { lead, start } = startAt([cue]);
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

/**
 * Рассылка: несколько надписей разом, у каждой свои адресаты, старт общий.
 * Кому досталось две, видит последнюю поверх первой. false — в какой-то нечего показывать.
 */
export function sendBatch(raws) {
  const cues = raws.map(normalizeCue);
  if (!cues.length || !cues.every(hasContent)) { ui.notifications.warn(game.i18n.localize("NARRATOR.EnterText")); return false; }
  const plan = batchPlan(cues, game.users.filter((u) => !u.isSelf).map((u) => u.id));
  const { lead, start } = startAt(cues);
  wipe(plan.cleared, plan.all);
  plan.items.forEach(({ cue, fresh, again }, i) => { // сообщения приходят по порядку: у кого две, вторая ляжет сверху
    live.push({ cue, start, until: Date.now() + lead + timing(cue).total });
    if (fresh.length) game.socket.emit(CHANNEL, { type: "narrator.show", cue, start }, { recipients: fresh });
    if (again.length) game.socket.emit(CHANNEL, { type: "narrator.show", cue: { ...cue, over: true }, start }, { recipients: again });
    showCue(i ? { ...cue, over: true } : cue, { start });
  });
  changed();
  return true;
}

/** Рассылка из сценария: показать отмеченные и пометить показанными. */
export function sendScriptBatch(scriptId, cues) {
  if (!sendBatch(cues)) return false;
  const ids = new Set(cues.map((c) => c.id));
  store.update((d) => d.scripts.find((s) => s.id === scriptId)?.cues.forEach((c) => { if (ids.has(c.id)) c.shown = true; }));
  return true;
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
        if (!game.user.isGM) break;
        ready.delete(senderId); // страницу перезагрузили — скачанное пропало
        readyNotify();
        sendWanted(senderId);
        alive().filter((l) => !l.gone?.has(senderId) && (everyone(l.cue) || l.cue.to.includes(senderId))).forEach((l, i) => {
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
      case "narrator.preload":
        if (!fromGM || !Array.isArray(msg.srcs)) return;
        preload(msg.srcs.filter((s) => typeof s === "string").slice(0, 200), (src, st) => {
          game.socket.emit(CHANNEL, { type: "narrator.ready", src, ...st }, { recipients: gmIds() });
        });
        break;
      case "narrator.ready": {
        if (!game.user.isGM || typeof msg.src !== "string" || !STATES.has(msg.state)) return;
        if (!ready.has(senderId)) ready.set(senderId, new Map());
        ready.get(senderId).set(msg.src, { state: msg.state, pct: Math.max(-1, Math.min(100, Math.trunc(+msg.pct) || 0)) });
        readyNotify();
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

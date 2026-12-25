/** Реакции зала: звук у всех за столом. Мастер просит, играет каждый у себя. */

import { allFiles, fileOf, pickTake, readCue } from "./logic.mjs";

const CHANNEL = "module.burn-cinema"; // единый канал контейнера
const MAX = 6;      // столько реакций звучит разом, дальше самая старая уходит
const FADE = 500;   // мс, за которые зал затихает
const LATE = 1500;  // мс: реакция опоздала сильнее — уже не к месту, молчим

const playing = new Map(); // звук → id реакции
const last = new Map();    // какая запись реакции играла в прошлый раз
let hush = 0;              // растёт с каждой «Тишиной»: реакция, что ещё грузится, уже не прозвучит
let notify = () => {};

/** Пульт узнаёт, какие табло горят. */
export const onPlayingChange = (fn) => { notify = fn; };
export const playingIds = () => new Set(playing.values());

async function play({ id, take, volume, at }) {
  // Нажатое, пока страница грузилась, ядро повторяет разом в конце загрузки; медленная сеть тоже опаздывает
  const late = () => game.time.serverTime - at > LATE;
  // Страницы игрок ещё не касался — браузер молчит. Ждать щелчка нельзя: смех раздастся не к месту.
  if (game.audio.locked || late()) return;
  const mine = hush;
  const sound = new foundry.audio.Sound(fileOf(id, take), { context: game.audio.interface });
  await sound.load();
  if (sound.failed || mine !== hush || late()) return;
  const over = () => { if (playing.delete(sound)) notify(); };
  sound.addEventListener("end", over);
  sound.addEventListener("stop", over);
  if (playing.size >= MAX) {
    const oldest = playing.keys().next().value;
    playing.delete(oldest);
    oldest.stop({ fade: FADE });
  }
  playing.set(sound, id);
  notify();
  await sound.play({ volume: foundry.audio.AudioHelper.inputToVolume(volume) });
}

const start = (cue) => play(cue).catch((e) => console.error("burn-cinema | реакции зала", e));

function quiet() {
  hush++;
  for (const sound of playing.keys()) sound.stop({ fade: FADE });
}

/* Записи скачиваются заранее, по одной: тогда реакция звучит сразу. */
let warmed = false;
async function warm() {
  if (warmed) return;
  warmed = true;
  for (const src of allFiles()) {
    try { await (await fetch(foundry.utils.getRoute(src), { priority: "low" })).arrayBuffer(); } catch { /* скачается, когда понадобится */ }
  }
}

/** Залом уже пользуются: записи нужны и тем, кто войдёт. */
export const inUse = () => warmed;

/** Мастер открыл пульт или нажал клавишу — всем приготовиться. userId — только этому игроку. */
export function getReady(userId) {
  game.socket.emit(CHANNEL, { type: "audience.warm" }, userId ? { recipients: [userId] } : {});
  if (!userId) warm();
}

export function react(id) {
  if (!warmed) getReady();
  const take = pickTake(id, last.get(id));
  last.set(id, take);
  const cue = { id, take, volume: game.settings.get("burn-cinema", "audienceVolume"), at: game.time.serverTime };
  game.socket.emit(CHANNEL, { type: "audience.play", ...cue });
  start(cue); // своё сообщение Мастеру не приходит
}

export function silence() {
  game.socket.emit(CHANNEL, { type: "audience.stop" });
  quiet();
}

export function listen() {
  game.socket.on(CHANNEL, (msg, senderId) => { // senderId подставляет сервер
    if (!game.ready || typeof msg?.type !== "string" || !msg.type.startsWith("audience.")) return;
    if (!game.users.get(senderId)?.isGM) return;
    if (msg.type === "audience.warm") warm();
    else if (msg.type === "audience.stop") quiet();
    else if (msg.type === "audience.play") {
      const cue = readCue(msg);
      if (cue) start(cue);
    }
  });
}

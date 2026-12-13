/**
 * Нарратор: сценарии и свои виды ГМа.
 *
 * Лежат в файле со случайным именем, а не в настройках мира: настройки любого scope уходят
 * каждому игроку целиком (разбор — в inspect/scripts/store.mjs), а в сценарии — будущее игры.
 */

import { filePrefix, isWorldFile, normalizeStore } from "./logic.mjs";

const DIR = "burn-narrator-secret";
const CHANNEL = "module.burn-cinema";
const FP = () => foundry.applications.apps.FilePicker.implementation;

export let data = normalizeStore(null);
export let loaded = false;
let file = null, loading = null;
let queue = Promise.resolve();
const pending = []; // правки, которых ещё нет в файле

export const newId = () => foundry.utils.randomID();

async function readFile() {
  let files;
  try { ({ files } = await FP().browse("data", DIR, { extensions: [".json"] })); } catch {
    try { await FP().createDirectory("data", DIR, {}); } catch (e) { if (!/exist/i.test(String(e?.message ?? e))) throw e; }
    ({ files } = await FP().browse("data", DIR, { extensions: [".json"] })); // папка могла и быть: пустой список стёр бы сценарии
  }
  const mine = files.filter((p) => isWorldFile(decodeURIComponent(p.split("/").pop()), game.world.id)).sort()[0];
  if (!mine) return normalizeStore(null);
  file = decodeURIComponent(mine.split("/").pop());
  const r = await fetch(`${foundry.utils.getRoute(mine)}?t=${Date.now()}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`${mine}: ${r.status}`);
  return normalizeStore(await r.json());
}

async function writeFile(d) {
  file ??= `${filePrefix(game.world.id)}${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("")}.json`;
  const res = await FP().upload("data", DIR, new File([JSON.stringify(d, null, 1)], file, { type: "application/json" }), {}, { notify: false });
  if (!res?.path) throw new Error("файл сценариев не записан");
}

/** Прочитать файл (один раз; force — заново, когда его записал другой ГМ). */
export async function load(force = false) {
  if (loaded && !force) return data;
  loading ??= queue.then(readFile).then((d) => {
    for (const fn of pending) fn(d);
    data = d; loaded = true;
  }).finally(() => { loading = null; });
  await loading;
  return data;
}

/**
 * Правка: сразу в памяти, потом поверх свежего файла — его мог записать второй ГМ.
 * @param {(d: object) => void} fn — должна пережить, что нужной записи уже нет
 */
export function update(fn) {
  fn(data);
  pending.push(fn);
  queue = queue.then(async () => {
    if (!pending.length) return;
    const fns = [...pending];
    try {
      const fresh = await readFile();
      for (const f of fns) f(fresh);
      await writeFile(fresh);
      pending.splice(0, fns.length);
      for (const f of pending) f(fresh);
      data = fresh; loaded = true;
    } catch (e) { // правки остались в pending: уйдут со следующей записью
      console.error("burn-cinema | нарратор: сценарий не сохранён", e);
      ui.notifications.error(game.i18n.localize("NARRATOR.SaveFailed"));
      return;
    }
    const gms = game.users.filter((u) => u.isGM && u.active && !u.isSelf).map((u) => u.id);
    if (gms.length) game.socket.emit(CHANNEL, { type: "narrator.changed" }, { recipients: gms });
  });
  return queue;
}

/* ───────────── Что помнит браузер ГМа ───────────── */

const readLocal = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const writeLocal = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* место кончилось */ } };

const memoKey = () => `burn-cinema.narrator.${game.world.id}`;
/** Черновик, выбранная надпись, открыта ли боковая панель. */
export const readMemo = () => readLocal(memoKey()) ?? {};
export const writeMemo = (m) => writeLocal(memoKey(), m);

const HISTORY = "burn-cinema.narrator-history", OLD = "narratorTextHistory";
export const readHistory = () => readLocal(HISTORY);
export const writeHistory = (h) => writeLocal(HISTORY, h);
export const readOldHistory = () => readLocal(OLD);
export const dropOldHistory = () => localStorage.removeItem(OLD);

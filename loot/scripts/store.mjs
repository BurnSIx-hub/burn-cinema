/**
 * 🔥 Добыча — хранилище записей (только у ГМа).
 *
 * Файл Data/burn-loot-secret/loot-<мир>-<128 бит>.json, имя нигде в мире не
 * записано. Почему не документ и не настройка — см. inspect/scripts/store.mjs:
 * сервер отдаёт мир всем клиентам без фильтра.
 */

import { MODULE_ID, FLAG, STORE_DIR, readFile, buildFile, newFileName, isWorldFile, isKey, normalizeRecord, bodyTab } from "./logic.mjs";

const L = (k) => game.i18n.localize(`BURNLOOT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNLOOT.${k}`, d);
const FP = () => foundry.applications.apps.FilePicker.implementation;
const state = { bodies: {}, gone: {}, file: null, text: "", loaded: false, queue: Promise.resolve() };
const tabs = new Map(); // ключ → вкладка: окно и мешочки спрашивают её на каждой перерисовке

async function ensureDir() {
  try { return await FP().browse("data", STORE_DIR, { extensions: [".json"] }); } catch { /* папки ещё нет */ }
  try { await FP().createDirectory("data", STORE_DIR, {}); } catch (e) {
    if (!/exist/i.test(String(e?.message ?? e))) throw e;
  }
  return FP().browse("data", STORE_DIR, { extensions: [".json"] });
}

const setBodies = (bodies) => { state.bodies = bodies; tabs.clear(); };

async function read() {
  const res = await ensureDir();
  let file = null, bodies = {}, gone = {}, text = "";
  for (const path of [...(res.files ?? [])].sort()) {
    const name = decodeURIComponent(path.split("/").pop());
    if (!isWorldFile(name, game.world.id)) continue;
    const r = await fetch(`${foundry.utils.getRoute(path)}?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(LF("Err.notRead", { file: `${STORE_DIR}/${name}`, status: r.status }));
    let got;
    const raw = await r.text();
    text += raw;
    try { got = readFile(raw); } catch (cause) { throw new Error(LF("Err.badFile", { file: `${STORE_DIR}/${name}` }), { cause }); }
    file = name;
    Object.assign(bodies, got.bodies);
    Object.assign(gone, got.gone);
  }
  state.file = file ?? state.file;
  state.text = text;
  setBodies(bodies);
  state.gone = gone;
  state.loaded = true;
}

const enqueue = (fn) => {
  const p = state.queue.then(fn, fn);
  state.queue = p.catch(() => {});
  return p;
};

export async function loadStore({ force = false } = {}) {
  if (!game.user.isGM || (state.loaded && !force)) return;
  await enqueue(async () => { if (force || !state.loaded) await read(); });
}

/** Копия записи или null. */
export function getRecord(key) {
  return isKey(key) && state.bodies[key] ? normalizeRecord(structuredClone(state.bodies[key])) : null;
}

/** Вкладка записи без копирования самой записи. */
export function tabOfKey(key) {
  if (!isKey(key)) return "none";
  if (!tabs.has(key)) tabs.set(key, bodyTab(state.bodies[key]));
  return tabs.get(key);
}

/**
 * Правки ГМа строго по одной, вместе с флагом токена: новый ключ берётся, когда
 * прежняя правка уже записала свой. Иначе две быстрые правки пустого моба
 * получали разные ключи, и первая терялась.
 */
let turn = Promise.resolve();
export function inTurn(fn) {
  const p = turn.then(fn);
  turn = p.catch(() => {});
  return p;
}

const otherGMs = () => game.users.filter((u) => u.isGM && u.active && u.id !== game.user.id).map((u) => u.id);

function usedKeys() {
  const out = new Set();
  for (const scene of game.scenes) for (const t of scene.tokens) {
    const k = t.flags?.[MODULE_ID]?.[FLAG]?.key;
    if (isKey(k)) out.add(k);
  }
  return out;
}

/**
 * Изменить записи: перечитать файл, дать fn поправить набор, записать.
 * Все изменения идут по очереди: два игрока не заберут одну вещь.
 * fn(bodies) → результат; исключение отменяет запись. Если файл тем временем
 * сменил другой ГМ, fn зовётся ещё раз — на свежих записях.
 */
export function mutate(fn, extraKeys = []) {
  if (!game.user.isGM) throw new Error("Только ГМ меняет добычу");
  return enqueue(async () => {
    await read();
    const gms = otherGMs();
    let work, result;
    for (let i = 0; ; i++) {
      work = structuredClone(state.bodies);
      result = await fn(work);
      if (state.file && JSON.stringify(work) === JSON.stringify(state.bodies)) return result; // писать нечего
      if (!gms.length || i >= 3) break;
      const was = state.text;
      await read();
      if (state.text === was) break;
    }
    const used = usedKeys();
    for (const k of extraKeys) used.add(k);
    const name = state.file ?? newFileName(game.world.id);
    const built = buildFile(work, used, state.gone);
    const file = new File([JSON.stringify(built)], name, { type: "application/json" });
    const res = await FP().upload("data", STORE_DIR, file, {}, { notify: false });
    if (!res?.path) throw new Error(L("Err.notWritten"));
    state.file = name;
    setBodies(built.bodies);
    state.gone = built.gone;
    if (gms.length) game.socket.emit(`module.${MODULE_ID}`, { type: "loot.storeChanged" }, { recipients: gms });
    return result;
  });
}

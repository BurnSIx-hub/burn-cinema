/**
 * 🔥 Добыча — хранилище записей (только у ГМа).
 *
 * Файл Data/burn-loot-secret/loot-<мир>-<128 бит>.json, имя нигде в мире не
 * записано. Почему не документ и не настройка — см. inspect/scripts/store.mjs:
 * сервер отдаёт мир всем клиентам без фильтра.
 */

import { MODULE_ID, FLAG, STORE_DIR, readFile, buildFile, newFileName, isWorldFile, isKey, normalizeRecord } from "./logic.mjs";

const FP = () => foundry.applications.apps.FilePicker.implementation;
const state = { bodies: {}, gone: {}, file: null, loaded: false, queue: Promise.resolve() };

async function ensureDir() {
  try { return await FP().browse("data", STORE_DIR, { extensions: [".json"] }); } catch { /* папки ещё нет */ }
  try { await FP().createDirectory("data", STORE_DIR, {}); } catch (e) {
    if (!/exist/i.test(String(e?.message ?? e))) throw e;
  }
  return FP().browse("data", STORE_DIR, { extensions: [".json"] });
}

async function read() {
  const res = await ensureDir();
  let file = null, bodies = {}, gone = {};
  for (const path of [...(res.files ?? [])].sort()) {
    const name = decodeURIComponent(path.split("/").pop());
    if (!isWorldFile(name, game.world.id)) continue;
    const r = await fetch(`${foundry.utils.getRoute(path)}?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`Добыча: не прочитан файл хранилища (${r.status})`);
    let got;
    try { got = readFile(await r.text()); } catch (e) { throw new Error(`${e.message} (${STORE_DIR}/${name})`); }
    file = name;
    Object.assign(bodies, got.bodies);
    Object.assign(gone, got.gone);
  }
  state.file = file ?? state.file;
  state.bodies = bodies;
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
 * fn(bodies) → результат; исключение отменяет запись.
 */
export function mutate(fn, extraKeys = []) {
  if (!game.user.isGM) throw new Error("Только ГМ меняет добычу");
  return enqueue(async () => {
    await read();
    const work = structuredClone(state.bodies);
    const result = await fn(work);
    const used = usedKeys();
    for (const k of extraKeys) used.add(k);
    const name = state.file ?? newFileName(game.world.id);
    const built = buildFile(work, used, state.gone);
    const file = new File([JSON.stringify(built)], name, { type: "application/json" });
    const res = await FP().upload("data", STORE_DIR, file, {}, { notify: false });
    if (!res?.path) throw new Error("Добыча: файл не записан");
    state.file = name;
    state.bodies = built.bodies;
    state.gone = built.gone;
    const gms = game.users.filter((u) => u.isGM && u.active && u.id !== game.user.id).map((u) => u.id);
    if (gms.length) game.socket.emit(`module.${MODULE_ID}`, { type: "loot.storeChanged" }, { recipients: gms });
    return result;
  });
}

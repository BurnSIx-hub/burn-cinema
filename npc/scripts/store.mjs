/**
 * 🃏 Карточки NPC — база карточек ГМа.
 *
 * Настройки мира сервер раздаёт всем клиентам (см. inspect/scripts/store.mjs),
 * поэтому полная база лежит в файле Data/burn-npc-secret/npc-<мир>-<128 бит>.json.
 * Имя нигде в мире не записано, список папки отдают только тем, у кого есть
 * право FILES_BROWSE. В настройке `npc-cards.allCards` остаются лишь карточки,
 * которые уже есть хотя бы у одного игрока, — их видно в коллекциях.
 *
 * Чистая логика (без Foundry) вынесена в функции с пометкой «чистая» —
 * их проверяет tools/npc-selftest.mjs.
 */

export const STORE_DIR = "burn-npc-secret";

/* ───────────────────────────── чистая логика ───────────────────────────── */

export function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** чистая */
export const filePrefix = (worldId) => `npc-${String(worldId).replace(/[^A-Za-z0-9_-]/g, "_")}-`;
/** чистая */
export const newFileName = (worldId) => `${filePrefix(worldId)}${randomHex(16)}.json`;
/** чистая: файл именно этого мира (мир «a» не берёт файлы мира «a-b»). */
export function isWorldFile(name, worldId) {
  const p = filePrefix(worldId);
  return name.startsWith(p) && /^[0-9a-f]{32}\.json$/.test(name.slice(p.length));
}

const isCard = (c) => c && typeof c === "object" && typeof c.id === "string" && c.id;
const isFolder = (f) => isCard(f) && typeof f.name === "string";

/** Поля карточки, которые знает только ГМ: в общую настройку они не попадают. */
export const GM_ONLY_FIELDS = ["folder", "givenAt"];

/** чистая: разобрать текст файла базы. Битый файл — исключение, не пустая база. */
export function parseBaseFile(text) {
  const data = JSON.parse(text);
  const cards = Array.isArray(data) ? data : data?.cards;
  if (!Array.isArray(cards)) throw new Error("NPC: в файле базы нет списка карточек");
  const folders = Array.isArray(data?.folders) ? data.folders.filter(isFolder) : [];
  const merged = Array.isArray(data?.merged) ? data.merged.filter((n) => typeof n === "string") : [];
  return { cards: cards.filter(isCard), folders, merged };
}

/** чистая: только карточки из файла базы. */
export const parseBase = (text) => parseBaseFile(text).cards;

/** чистая: склеить списки по id, более поздний список главнее, порядок — первого появления. */
export function mergeCards(...lists) {
  const out = new Map();
  for (const list of lists) for (const c of list ?? []) if (isCard(c)) out.set(c.id, c);
  return [...out.values()];
}

/** чистая: id карточек, которые есть хотя бы у одного игрока. */
export function heldIds(playerCards) {
  const out = new Set();
  for (const ids of Object.values(playerCards ?? {})) for (const id of Array.isArray(ids) ? ids : []) out.add(id);
  return out;
}

/**
 * чистая: что держать в общей настройке — карточки базы, которые есть хотя бы
 * у одного игрока. Удалённой из базы карточки здесь нет: удаление убирает её
 * и из коллекций, как раньше.
 */
export function publishedFrom(base, playerCards) {
  const held = heldIds(playerCards);
  return base.filter((c) => isCard(c) && held.has(c.id)).map((c) => {
    const out = { ...c };
    for (const k of GM_ONLY_FIELDS) delete out[k];
    return out;
  });
}

/**
 * чистая: коллекции без мусора — без удалённых карточек, удалённых игроков,
 * повторов и пустых списков. null — чистить нечего.
 */
export function prunePlayerCards(playerCards, cardIds, userIds) {
  const cards = new Set(cardIds), users = new Set(userIds);
  const out = {};
  for (const [uid, ids] of Object.entries(playerCards ?? {})) {
    if (!users.has(uid) || !Array.isArray(ids)) continue;
    const kept = [...new Set(ids.filter((id) => cards.has(id)))];
    if (kept.length) out[uid] = kept;
  }
  return JSON.stringify(out) === JSON.stringify(playerCards ?? {}) ? null : out;
}

/** чистая: карточки папки. "all" — все, "none" — без папки или в удалённой папке. */
export function cardsInFolder(cards, folders, folderId) {
  if (folderId === "all") return cards;
  const known = new Set(folders.map((f) => f.id));
  if (folderId === "none") return cards.filter((c) => !c.folder || !known.has(c.folder));
  return cards.filter((c) => c.folder === folderId);
}

/* ───────────────────────────── файл ГМа ───────────────────────────── */

const L = (k) => game.i18n.localize(`NPCCARDS.${k}`);
const LF = (k, d) => game.i18n.format(`NPCCARDS.${k}`, d);
const FP = () => foundry.applications.apps.FilePicker.implementation;
// merged — другие файлы этого мира, уже влитые в наш (удалить их Foundry не умеет)
const state = { cards: [], folders: [], merged: [], file: null, loaded: false, queue: Promise.resolve() };

const enqueue = (fn) => {
  const p = state.queue.then(fn, fn);
  state.queue = p.catch(() => {});
  return p;
};

async function ensureDir() {
  try { return await FP().browse("data", STORE_DIR, { extensions: [".json"] }); } catch { /* папки ещё нет */ }
  try { await FP().createDirectory("data", STORE_DIR, {}); } catch (e) {
    if (!/exist/i.test(String(e?.message ?? e))) throw e;
  }
  return FP().browse("data", STORE_DIR, { extensions: [".json"] });
}

async function writeFile(cards, folders = state.folders) {
  const name = state.file ?? newFileName(game.world.id);
  const file = new File([JSON.stringify({ version: 1, cards, folders, ...(state.merged.length ? { merged: state.merged } : {}) })], name, { type: "application/json" });
  const res = await FP().upload("data", STORE_DIR, file, {}, { notify: false });
  if (!res?.path) throw new Error(L("Err.notWritten"));
  state.file = name;
  state.cards = cards;
  state.folders = folders;
}

/**
 * Прочитать базу. Файла мира ещё нет — первая загрузка после обновления:
 * переносим в файл всё, что лежало в общей настройке (там была вся база).
 */
async function read(publishedNow) {
  const res = await ensureDir();
  const found = [];
  for (const path of [...(res.files ?? [])].sort()) {
    const name = decodeURIComponent(path.split("/").pop());
    if (!isWorldFile(name, game.world.id)) continue;
    const r = await fetch(`${foundry.utils.getRoute(path)}?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(LF("Err.notRead", { file: `${STORE_DIR}/${name}`, status: r.status }));
    let got;
    try { got = parseBaseFile(await r.text()); } catch (cause) { throw new Error(LF("Err.badFile", { file: `${STORE_DIR}/${name}` }), { cause }); }
    found.push({ name, ...got });
  }
  // Файлов может быть два: два ГМа завели базу разом или рядом положили копию.
  // Пишем всегда в первый, поэтому его карточки главнее, а влитые раз больше
  // не читаем — иначе они возвращали бы старый текст и удалённые карточки.
  const done = new Set(found.flatMap((f) => f.merged));
  const main = found.find((f) => !done.has(f.name)) ?? found[0];
  const extra = main ? found.filter((f) => f !== main && !main.merged.includes(f.name)) : [];
  const file = main?.name;
  const cards = mergeCards(...extra.map((f) => f.cards), main?.cards);
  const folders = mergeCards(...extra.map((f) => f.folders), main?.folders);
  state.merged = main ? [...main.merged, ...extra.map((f) => f.name)] : [];
  if (!file) {
    state.file = null;
    const old = publishedNow();
    if (old.length) await writeFile(old, []);
    else { state.cards = []; state.folders = []; }
  } else {
    state.file = file;
    state.cards = cards;
    state.folders = folders;
  }
  state.loaded = true;
}

/** Копия файла базы рядом с ним. Имя другое — за базу мира её не примут. */
export async function backupBase() {
  const name = `copy-${game.world.id}-${randomHex(16)}.json`;
  const file = new File([JSON.stringify({ version: 1, cards: state.cards, folders: state.folders })], name, { type: "application/json" });
  const res = await FP().upload("data", STORE_DIR, file, {}, { notify: false });
  if (!res?.path) throw new Error(L("Err.notWritten"));
}

export const isLoaded = () => state.loaded;
/** Копия базы (только у ГМа после loadBase). */
export const baseCards = () => structuredClone(state.cards);
/** Копия папок картотеки (только у ГМа). */
export const baseFolders = () => structuredClone(state.folders);

export async function loadBase(publishedNow, { force = false } = {}) {
  if (!game.user.isGM || (state.loaded && !force)) return;
  await enqueue(async () => { if (force || !state.loaded) await read(publishedNow); });
}

/**
 * Изменить базу: перечитать файл, дать fn поправить список, записать.
 * fn(cards, folders) может менять списки на месте или вернуть {cards, folders, result}.
 */
export function mutateBase(publishedNow, fn, notifyGMs) {
  if (!game.user.isGM) throw new Error("Базу карточек меняет только ГМ");
  return enqueue(async () => {
    await read(publishedNow);
    const work = structuredClone(state.cards);
    const workFolders = structuredClone(state.folders);
    const out = await fn(work, workFolders);
    const cards = Array.isArray(out?.cards) ? out.cards : work;
    const folders = Array.isArray(out?.folders) ? out.folders : workFolders;
    await writeFile(cards.filter(isCard), folders.filter(isFolder));
    notifyGMs?.();
    return out?.result ?? out;
  });
}

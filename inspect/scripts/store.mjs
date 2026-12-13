/**
 * 🔥 Осмотр предметов — хранилище текстов зон (только у ГМа).
 *
 * Почему файл, а не документ или настройка (проверено по ядру 14.371,
 * resources/app/dist):
 *  - packages/world.mjs, World.#b собирает мир для клиента через
 *    db.JournalEntry.dump(), db.Setting.dump() и т. д. без фильтра по
 *    пользователю: журнал с ownership NONE, флаги и настройки любого
 *    scope уходят каждому игроку;
 *  - ChatMessage рассылается всем, шёпот прячет только клиент;
 *  - компендий: индекс уходит всем, а get из пака (server-backend
 *    modifyDocument → _getDocuments) права не проверяет;
 *  - файлы папки данных раздаются по HTTP (server/express.mjs,
 *    express.static без списка каталога), а список файлов отдаёт только
 *    files.mjs при праве FILES_BROWSE (по умолчанию TRUSTED и выше).
 * Поэтому тексты лежат в JSON-файлах со случайным 128-битным именем в
 * STORE_DIR. Имя файла нигде в мире не записано: ГМ находит его
 * просмотром папки. Подбирать имя бесполезно.
 *
 * Файлы мира: world-<worldId>-<hex>.json (главный, его пишет ГМ). Любые
 * другие *.json в папке (выгрузка Картографа) читаются, но не
 * переписываются; для зон, правленных в Foundry, файл мира главнее.
 */

import {
  MODULE_ID, STORE_DIR, BEHAVIOR_TYPE, mergeStore, buildStoreFile, newWorldFileName,
  normalizeSecret, isTextKey, isWorldFile
} from "./logic.mjs";

const FP = () => foundry.applications.apps.FilePicker.implementation;

const state = {
  zones: {},          // textKey → {text, textFail, gmNote}
  mainFile: null,     // имя главного файла мира
  edited: new Set(),  // ключи, правленные в Foundry: главнее выгрузок
  kept: new Set(),    // ключи, которые уже лежат в файле мира
  loaded: false,
  loading: null,
  saving: Promise.resolve()
};

async function ensureDir() {
  try {
    await FP().browse("data", STORE_DIR);
  } catch {
    try { await FP().createDirectory("data", STORE_DIR, {}); } catch (e) {
      if (!/exist/i.test(String(e?.message ?? e))) throw e;
    }
  }
}

/**
 * Файл хранилища или дневника. Оборванный — ошибка, а не «пусто»: его мог как раз
 * писать другой ГМ, и следующая запись стёрла бы все тексты.
 */
export async function readFile(path, tries = 2) {
  try {
    const r = await fetch(`${foundry.utils.getRoute(path)}?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    const text = await r.text();
    if (text.trim()) JSON.parse(text);
    else if (tries > 1) throw new Error(`${path}: пустой файл`);
    return text;
  } catch (e) {
    if (tries <= 1) throw e;
    await new Promise((ok) => setTimeout(ok, 500));
    return readFile(path, tries - 1);
  }
}

async function readAll() {
  await ensureDir();
  const res = await FP().browse("data", STORE_DIR, { extensions: [".json"] });
  const files = [];
  for (const path of res.files ?? []) {
    const name = decodeURIComponent(path.split("/").pop());
    try {
      files.push({ name, data: await readFile(path) });
    } catch (e) {
      // Без своего файла зоны стали бы пустыми, а первая правка завела бы второй
      if (isWorldFile(name, game.world.id)) throw e;
      console.warn(`${MODULE_ID} | осмотр: не прочитан ${name}`, e);
    }
  }
  return files;
}

/** Загрузить (или перечитать) хранилище. Только ГМ. */
export async function loadStore({ force = false } = {}) {
  if (!game.user.isGM) return state;
  if (state.loaded && !force) return state;
  // Начатое чтение могло не застать свежую запись — с force читаем после него
  if (force && state.loading) await state.loading.catch(() => {});
  state.loading ??= (async () => {
    try {
      Object.assign(state, mergeStore(await readAll(), game.world.id));
      state.loaded = true;
    } finally {
      state.loading = null;
    }
  })();
  await state.loading;
  return state;
}

/** Тексты зоны по ключу (ГМ). */
export function getSecret(key) {
  return normalizeSecret(isTextKey(key) ? state.zones[key] : null);
}

export function hasStoreEntry(key) {
  return isTextKey(key) && !!state.zones[key];
}

/** Ключи текстов, которые есть в мире (по всем сценам). */
function usedKeys() {
  const keys = new Set();
  for (const scene of game.scenes) {
    for (const region of scene.regions) {
      for (const b of region.behaviors) {
        if (b.type === BEHAVIOR_TYPE && isTextKey(b.system?.textKey)) keys.add(b.system.textKey);
      }
    }
  }
  return keys;
}

/** Сколько зон мира берут тексты по этому ключу: у копии зоны он общий с оригиналом. */
export function keyUses(key) {
  let n = 0;
  for (const scene of game.scenes) for (const region of scene.regions) for (const b of region.behaviors) {
    if (b.type === BEHAVIOR_TYPE && b.system?.textKey === key) n++;
  }
  return n;
}

async function writeMain() {
  // Тексты зон, которых сейчас нет в мире, остаются в файле: сцену могли убрать
  // в сборник, а удаление региона — отменить
  const keys = new Set([...state.kept, ...state.edited, ...usedKeys()]);
  const body = JSON.stringify(buildStoreFile(state.zones, keys, state.edited), null, 1);
  state.mainFile ??= newWorldFileName(game.world.id);
  const file = new File([body], state.mainFile, { type: "application/json" });
  await ensureDir();
  const res = await FP().upload("data", STORE_DIR, file, {}, { notify: false });
  if (!res?.path) throw new Error("Осмотр: файл текстов не записан (upload)");
  state.kept = keys;
}

/**
 * Записать тексты зоны и сохранить файл мира. Только ГМ.
 * @param {Record<string, object>} entries — textKey → тексты
 */
export async function setSecrets(entries) {
  if (!game.user.isGM) throw new Error("Только ГМ пишет тексты осмотра");
  // Последовательно и поверх свежего файла: его могли записать другой ГМ или
  // вторая вкладка, а запись из своей памяти стёрла бы их тексты.
  const run = async () => {
    await loadStore({ force: true });
    for (const [k, v] of Object.entries(entries)) {
      if (!isTextKey(k)) continue;
      state.zones[k] = normalizeSecret(v);
      state.edited.add(k);
    }
    await writeMain();
  };
  const saving = state.saving.then(run);
  state.saving = saving.catch(() => {});
  await saving;
  // Другие ГМы перечитают хранилище.
  const gms = game.users.filter((u) => u.isGM && u.active && u.id !== game.user.id).map((u) => u.id);
  if (gms.length) game.socket.emit(`module.${MODULE_ID}`, { type: "inspect.storeChanged" }, { recipients: gms });
}

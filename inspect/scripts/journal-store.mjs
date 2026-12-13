/**
 * 🔥 Дневник находок — сторона ГМа: записать увиденное и отдать дневник игроку.
 *
 * Флаги пользователя и настройки мира сервер рассылает всем игрокам (см. store.mjs),
 * а в дневнике чужие тайны. Поэтому дневники лежат там же, где тексты осмотра:
 * по файлу со случайным именем на игрока, и игрок получает только свой — от ГМа.
 */

import { MODULE_ID, STORE_DIR, TARGET, randomHex } from "./logic.mjs";
import { readFile } from "./store.mjs";
import { mergeFind, parseJournal, isJournalFile, journalPrefix } from "./finds.mjs";
import { wallsOf, tokenOf, tokenShape, nowOf } from "./targets.mjs";

const DIR = `${STORE_DIR}/journal`;
const FP = () => foundry.applications.apps.FilePicker.implementation;

const browse = async () => (await FP().browse("data", DIR, { extensions: [".json"] })).files ?? [];

async function listFiles() {
  try {
    return await browse();
  } catch {
    return null; // папки ещё нет
  }
}

const fileOf = (files, userId) => files?.find((path) => isJournalFile(decodeURIComponent(path.split("/").pop()), game.world.id, userId)) ?? null;

const readFinds = async (path) => (path ? parseJournal(await readFile(path)) : []);

/** Дневник игрока. Только ГМ. */
export async function journalOf(userId) {
  await writing;
  return readFinds(fileOf(await listFiles(), userId));
}

/** У кого из игроков дневник уже есть. */
export async function journalOwners() {
  const files = await listFiles();
  return game.users.filter((u) => !u.isGM && fileOf(files, u.id));
}

let writing = Promise.resolve();

async function addTo(userId, path, find) {
  const finds = mergeFind(await readFinds(path), find);
  if (!finds) return;
  const name = path ? decodeURIComponent(path.split("/").pop()) : `${journalPrefix(game.world.id, userId)}${randomHex(16)}.json`;
  const file = new File([JSON.stringify({ version: 1, finds })], name, { type: "application/json" });
  const res = await FP().upload("data", DIR, file, {}, { notify: false });
  if (!res?.path) throw new Error("Дневник находок: файл не записан (upload)");
}

/** Дописать находку в дневники игроков. Читаем файл перед каждой записью: его мог дополнить другой ГМ. */
export function recordFind(userIds, find) {
  if (!userIds.length || !find.parts.length) return Promise.resolve();
  const run = async () => {
    let files = await listFiles();
    if (!files) {
      for (const dir of [STORE_DIR, DIR]) {
        await FP().createDirectory("data", dir, {}).catch((e) => { if (!/exist/i.test(String(e?.message ?? e))) throw e; });
      }
      files = await browse(); // папка могла и быть: без списка завели бы второй дневник
    }
    let failed = null; // один испорченный дневник остальным не помеха
    for (const id of userIds) await addTo(id, fileOf(files, id), find).catch((e) => { failed ??= e; });
    if (failed) throw failed;
  };
  const done = writing.then(run);
  writing = done.catch(() => {});
  return done;
}

/* ───────────────────────── Из чего рисуют набросок ───────────────────────── */

const VIDEO = /\.(webm|mp4|m4v|ogv)(\?|$)/i;
const round = (v) => Math.round(v * 1e4) / 1e4;

/**
 * Квадрат карты вокруг зоны: какие картинки и где в нём лежат (в долях квадрата).
 * Записываем сразу: тайл потом могут убрать, а сцену — удалить. Рисует уже
 * клиент игрока.
 */
export function sketchOf(behavior, levelId = null) {
  const region = behavior.parent, scene = region.parent, b = region.bounds, d = scene.dimensions;
  if (!b?.width || !b.height) return null;
  const span = Math.max(d.size * 2.6, b.width * 1.6, b.height * 1.6);
  // У края карты квадрат сдвигаем внутрь: пустоту за краем рисовать незачем
  const start = (c, lo, len) => (len > span ? Math.min(lo + len - span, Math.max(lo, c - span / 2)) : c - span / 2);
  const x0 = start(b.x + b.width / 2, d.sceneX, d.sceneWidth), y0 = start(b.y + b.height / 2, d.sceneY, d.sceneHeight);
  const at = (x, y, w, h) => ({ x: round((x - x0) / span), y: round((y - y0) / span), w: round(w / span), h: round(h / span) });
  const layers = [];

  const level = scene.levels?.get(levelId) ?? scene.initialLevel ?? null;
  const bg = level?.background?.src ?? scene.firstLevel?.background?.src;
  if (bg) layers.push({ src: bg, ...at(d.sceneX, d.sceneY, d.sceneWidth, d.sceneHeight) });

  const top = level?.elevation?.top ?? Infinity;
  const tiles = scene.tiles.filter((t) => {
    // Крыши и верхние ярусы закрыли бы сам предмет
    if (t.hidden || !t.texture.src || VIDEO.test(t.texture.src) || t.occlusion.modes.size || t.elevation >= top) return false;
    if (level && !t.includedInLevel(level.id)) return false;
    const r = Math.hypot(t.width, t.height);
    return t.x + r > x0 && t.x - r < x0 + span && t.y + r > y0 && t.y - r < y0 + span;
  });
  tiles.sort((a, c) => (a.elevation - c.elevation) || (a.sort - c.sort));
  for (const t of tiles.slice(-12)) {
    const ax = t.texture.anchorX ?? 0.5, ay = t.texture.anchorY ?? 0.5;
    layers.push({ src: t.texture.src, ...at(t.x - t.width * ax, t.y - t.height * ay, t.width, t.height), ax, ay, r: t.rotation, a: t.alpha });
  }

  const td = tokenOf(behavior);
  if (td?.texture.src && !VIDEO.test(td.texture.src)) {
    const s = tokenShape(td);
    layers.push({
      src: td.texture.src, ...at(s.x - s.radiusX, s.y - s.radiusY, s.radiusX * 2, s.radiusY * 2),
      ax: 0.5, ay: 0.5, r: td.lockRotation ? 0 : td.rotation, sx: td.texture.scaleX, sy: td.texture.scaleY, fit: true
    });
  }

  // На картах проём обычно пустой: полотно двери дорисовываем
  if (behavior.system.target?.kind === TARGET.DOOR && nowOf(behavior) !== "open") {
    for (const w of wallsOf(behavior)) {
      const [x1, y1, x2, y2] = w.c;
      layers.push({ door: [(x1 - x0) / span, (y1 - y0) / span, (x2 - x0) / span, (y2 - y0) / span].map(round) });
    }
  }
  return layers.length ? { v: 1, grid: round(d.size / span), layers } : null;
}

export const journalError = (e) => {
  console.error(`${MODULE_ID} | дневник находок`, e);
  ui.notifications.error(game.i18n.localize("BURNINSPECT.StoreError"));
};

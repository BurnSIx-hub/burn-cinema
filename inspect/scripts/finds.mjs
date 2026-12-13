/**
 * 🔥 Дневник находок — чистая логика без Foundry: что в него попадает и как
 * ложится на страницы. Грузится и в браузере, и в node (tools/inspect-selftest.mjs).
 *
 * Находка: {id, sceneId, scene, title, t, parts, sketch}.
 * Часть:   {k, html, check?: {act, skill, ok}} — k говорит, какой это текст зоны
 *          («состояние.intro» или «состояние.проверка»), чтобы повтор его заменял.
 */

import { OUTCOME, isBlank } from "./logic.mjs";

/**
 * Части находки из composeView. Проверку без текста («Ничего примечательного»)
 * в дневник не пишем.
 * @param {(html: string) => string} clean — убрать нераскрытые секреты
 * @param {boolean} told — показал Мастер: игрок ничего не бросал
 */
export function findParts(stateId, parts, clean = (x) => x, told = false) {
  return parts.map((p) => {
    const part = { k: `${stateId}.${p.id}`, html: clean(p.html) };
    if (p.check && !told) part.check = { act: p.check.act, skill: p.check.skill, ok: p.outcome === OUTCOME.SUCCESS };
    return part;
  }).filter((p) => !isBlank(p.html));
}

/** Одна часть вместо прежней: удачу провалом не затираем, бросок — показом того же текста. */
function betterPart(old, now) {
  if (!old) return now;
  if (old.check?.ok && now.check?.ok === false) return old;
  if (old.html === now.html && (!now.check || old.check?.ok === now.check.ok)) return old;
  return now;
}

/**
 * Дописать находку в дневник.
 * @returns {object[]|null} новый список; null — ничего нового игрок не увидел
 */
export function mergeFind(finds, find) {
  if (!find.parts.length) return null;
  const at = finds.findIndex((f) => f.id === find.id);
  if (at < 0) return [...finds, find];
  const old = finds[at], parts = [...old.parts];
  let changed = old.title !== find.title || old.scene !== find.scene;
  for (const p of find.parts) {
    const i = parts.findIndex((x) => x.k === p.k);
    const best = betterPart(parts[i], p);
    if (best === parts[i]) continue;
    changed = true;
    if (i < 0) parts.push(p); else parts[i] = best;
  }
  if (!changed) return null;
  return finds.with(at, { ...old, title: find.title, scene: find.scene, parts });
}

/** Файл дневника игрока; мусор — пустой список. */
export function parseJournal(json) {
  let data = json;
  if (typeof json === "string") {
    try { data = JSON.parse(json); } catch { return []; }
  }
  if (!Array.isArray(data?.finds)) return [];
  return data.finds.filter((f) => f && typeof f.id === "string" && Array.isArray(f.parts)).map((f) => ({
    id: f.id, sceneId: String(f.sceneId ?? ""), scene: String(f.scene ?? ""), title: String(f.title ?? ""),
    t: Number(f.t) || 0, sketch: f.sketch ?? null,
    parts: f.parts.filter((p) => typeof p?.k === "string" && typeof p.html === "string")
  }));
}

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");
/** Имя файла дневника: мир, игрок и 128 бит случайности. */
export const journalPrefix = (worldId, userId) => `${safe(worldId)}-${safe(userId)}-`;
export function isJournalFile(name, worldId, userId) {
  const p = journalPrefix(worldId, userId);
  return name.startsWith(p) && /^[0-9a-f]{32}\.json$/.test(name.slice(p.length));
}

/* ─────────────────────────────── Страницы ───────────────────────────────── */

/** Высота строк оглавления, те же числа в journal.css. */
export const ROW = Object.freeze({ chap: 50, find: 76 });

/** По местам, места — по первой находке; имя места берём самое свежее. */
export function byPlace(finds) {
  const places = new Map();
  for (const f of finds) {
    const p = places.get(f.sceneId) ?? places.set(f.sceneId, { name: "", finds: [] }).get(f.sceneId);
    p.name = f.scene || p.name;
    p.finds.push(f);
  }
  return [...places.values()];
}

/**
 * Разложить оглавление по страницам. Заголовок места не остаётся внизу один,
 * а на новой странице повторяется.
 * @param {{name: string, finds: object[]}[]} places
 * @param {number} first — высота первой страницы: на ней ещё название и поиск
 * @param {number} rest — высота остальных
 * @returns {{place?: string, find?: object}[][]} страницы, хотя бы одна
 */
export function layoutContents(places, first, rest) {
  const pages = [[]];
  let room = first;
  const turn = () => { pages.push([]); room = rest; };
  for (const { name, finds } of places) {
    if (room < ROW.chap + ROW.find && pages.at(-1).length) turn();
    pages.at(-1).push({ place: name });
    room -= ROW.chap;
    for (const find of finds) {
      if (room < ROW.find) {
        turn();
        pages.at(-1).push({ place: name });
        room -= ROW.chap;
      }
      pages.at(-1).push({ find });
      room -= ROW.find;
    }
  }
  return pages;
}

/** Слова находки для поиска. */
export function findWords(find, skillName = (s) => s) {
  const text = find.parts.map((p) => `${p.check ? skillName(p.check) : ""} ${p.html}`).join(" ");
  return `${find.title} ${find.scene} ${text}`.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").toLowerCase();
}

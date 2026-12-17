/**
 * Data layer for session-ratings.
 *
 * The world setting `chapters` holds chapters; a chapter holds its sessions
 * (shape — logic.mjs). Each session keeps:
 *   - `stats` : plaintext aggregate — count + per-criterion/overall averages,
 *               the only rating data players can read
 *   - `enc`   : AES-GCM ciphertext of the identified per-user votes; only the
 *               GM (who holds the key) can decrypt it
 * A chapter's own score is the mean of its closed sessions (logic.chapterStats).
 *
 * Only the GM writes the world setting. Players submit votes over the socket.
 * A player's own vote is mirrored into a private client-scope setting (`myVotes`)
 * so they can see "you voted" and edit their vote without exposing anyone.
 */

import { canEncrypt, encryptJSON, decryptJSON } from "./crypto.mjs";
import {
  cleanScale, cleanScores, emptyStats, mean, statsFromRaw, remapRaw,
  migrateChapter, findSession, findOpen, hasVotes, DEFAULT_SCALE
} from "./logic.mjs";

export { mean };
export const MODULE_ID = "session-ratings";
export const SETTING_CHAPTERS = "chapters";
export const SETTING_CRITERIA = "criteria";
export const SETTING_SCALE = "scale";
export const SETTING_MYVOTES = "myVotes"; // client scope, this browser only

export function i18n(key, data) {
  const full = `${MODULE_ID}.${key}`;
  return data ? game.i18n.format(full, data) : game.i18n.localize(full);
}

/** Набор критериев для новых глав (через запятую в настройках). */
export function getCriteria() {
  const raw = game.settings.get(MODULE_ID, SETTING_CRITERIA) ?? "";
  const list = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : [i18n("Defaults.Overall")];
}

export const getDefaultScale = () => cleanScale(game.settings.get(MODULE_ID, SETTING_SCALE) ?? DEFAULT_SCALE);

/** Запомнить набор для новых глав. Запятая в имени разорвала бы список. */
export async function setDefaults(criteria, scale) {
  await game.settings.set(MODULE_ID, SETTING_CRITERIA, criteria.map((l) => l.replace(/,/g, " ")).join(", "));
  await game.settings.set(MODULE_ID, SETTING_SCALE, cleanScale(scale));
}

/** Full chapters array (a deep copy — safe to mutate before saving), всегда в новом виде. */
export function getChapters() {
  const raw = game.settings.get(MODULE_ID, SETTING_CHAPTERS) ?? [];
  return foundry.utils.deepClone(raw).map((c) => {
    const ch = migrateChapter(c);
    ch.criteria ??= getCriteria(); // главы 0.1.x без своего набора
    return ch;
  });
}

export function getChapter(id) {
  return getChapters().find((c) => c.id === id) ?? null;
}

export const getSession = (sid) => findSession(getChapters(), sid);
export const getOpenSession = () => findOpen(getChapters());

/** Persist. GM only — callers on player clients must route through the socket. */
export async function saveChapters(chapters) {
  if (!game.user?.isGM) {
    console.warn(`${MODULE_ID} | saveChapters called on a non-GM client — ignored`);
    return;
  }
  await game.settings.set(MODULE_ID, SETTING_CHAPTERS, chapters);
}

/**
 * Все записи глав — по одной. Чтение, шифрование и запись разнесены по времени
 * (await), и два голоса подряд читали один снимок: второй затирал первый.
 */
let _queue = Promise.resolve();
function serial(fn) {
  const p = _queue.then(fn, fn);
  _queue = p.catch(() => {});
  return p;
}

/** Новая глава, сессий пока нет. GM only. */
export const createChapter = (opts) => serial(async () => {
  const { title, poster = "", description = "", criteria, scale } = opts;
  const chapters = getChapters();
  const number = chapters.reduce((m, c) => Math.max(m, c.number ?? 0), 0) + 1;
  chapters.push({
    id: foundry.utils.randomID(),
    number,
    title: title?.trim() || i18n("Chapter.Untitled", { n: number }),
    poster: poster || "",
    description: description || "",
    createdAt: Date.now(),
    status: "active",
    scale: cleanScale(scale ?? getDefaultScale()),
    criteria: criteria?.length ? criteria : getCriteria(),
    sessions: []
  });
  await saveChapters(chapters);
});

export const updateChapter = (id, patch) => serial(async () => {
  const chapters = getChapters();
  const ch = chapters.find((c) => c.id === id);
  if (!ch) return null;
  Object.assign(ch, patch);
  await saveChapters(chapters);
  return ch;
});

export const deleteChapter = (id) => serial(async () => {
  await saveChapters(getChapters().filter((c) => c.id !== id));
});

/** Расшифровать голоса всех сессий главы с голосами. null — ключа нет. */
async function decryptAll(ch) {
  const out = {};
  for (const s of ch.sessions) {
    if (!s.stats?.count) { out[s.id] = {}; continue; }
    const raw = s.enc ? await decryptJSON(s.enc) : null;
    if (!raw || typeof raw !== "object") return null;
    out[s.id] = raw;
  }
  return out;
}

/** ГМ: голоса главы для формы правки — сколько оценок у критериев; null — не расшифровать. */
export async function chapterRaws(id) {
  const ch = getChapter(id);
  if (!ch) return null;
  if (!ch.sessions.some((s) => s.stats?.count)) return [];
  const all = await decryptAll(ch);
  return all ? Object.values(all) : null;
}

/**
 * Правка главы с критериями: `map` — прежнее имя → новое или null.
 * Голоса всех сессий переписываются под новые имена.
 * → true; false — голоса не расшифровать; null — главы уже нет.
 */
export const editChapter = (id, patch, map) => serial(async () => {
  const chapters = getChapters();
  const ch = chapters.find((c) => c.id === id);
  if (!ch) return null;
  const renames = map && Object.entries(map).some(([from, to]) => from !== to);
  if (renames && ch.sessions.some((s) => s.stats?.count)) {
    const all = await decryptAll(ch);
    if (!all) return false;
    for (const s of ch.sessions) {
      if (!s.stats?.count) continue;
      const raw = remapRaw(all[s.id], map);
      s.enc = await encryptJSON(raw);
      s.stats = statsFromRaw(raw, patch.criteria ?? ch.criteria);
    }
  }
  if (hasVotes(ch)) delete patch.scale; // голоса уже в прежней шкале
  Object.assign(ch, patch);
  // Новые критерии без оценок: в итогах сессий им нужна пустая строка.
  for (const s of ch.sessions) for (const l of ch.criteria) (s.stats.perCriterion ??= {})[l] ??= null;
  await saveChapters(chapters);
  return true;
});

/** ГМ: новая сессия главы и сразу голосование. → id сессии */
export const startSession = (chapterId) => serial(async () => {
  const chapters = getChapters();
  const ch = chapters.find((c) => c.id === chapterId);
  if (!ch || findOpen(chapters)) return null;
  const session = {
    id: foundry.utils.randomID(),
    number: ch.sessions.reduce((m, s) => Math.max(m, s.number ?? 0), 0) + 1,
    createdAt: Date.now(),
    status: "open",
    stats: emptyStats(),
    enc: canEncrypt ? await encryptJSON({}) : ""
  };
  ch.sessions.push(session);
  ch.status = "active";
  await saveChapters(chapters);
  return session.id;
});

/** ГМ: закрыть голосование сессии. Без голосов сессия не остаётся. → { chapter, session } или null */
export const closeSession = (sid) => serial(async () => {
  const chapters = getChapters();
  const hit = findSession(chapters, sid);
  if (!hit || hit.session.status !== "open") return null;
  if (hit.session.stats?.count) hit.session.status = "closed";
  else hit.chapter.sessions = hit.chapter.sessions.filter((s) => s.id !== sid);
  await saveChapters(chapters);
  return hit;
});

export const setChapterStatus = (id, status) =>
  updateChapter(id, status === "done" ? { status, doneAt: Date.now() } : { status });

/** Decrypt the identified votes of one session. GM only; null if no/foreign key. */
export async function decryptVotes(session) {
  if (!session?.enc) return {};
  const raw = await decryptJSON(session.enc);
  return raw ?? null;
}

/**
 * Record (or replace) one user's vote. GM only — the write half of the socket
 * handshake. Decrypts the blob, updates it, recomputes public stats, re-encrypts.
 */
export const recordVote = (sid, userId, scores, opts) => serial(() => _recordVote(sid, userId, scores, opts));
let _toast = null;
/** Одно сообщение о незаписанном голосе, а не стопка: пять вечных заняли бы все места уведомлений. */
function refuse(key) {
  _toast?.remove?.();
  _toast = ui.notifications?.error(i18n(key), { permanent: true });
  return null;
}

async function _recordVote(sid, userId, scores, { openOnly = false, waited = false } = {}) {
  const chapters = getChapters();
  const hit = findSession(chapters, sid);
  if (!hit) return null;
  const { chapter: ch, session: s } = hit;
  if (openOnly && s.status !== "open") return null; // голос игрока — только в открытую сессию

  const clean = cleanScores(scores, ch.criteria, ch.scale);
  if (!Object.keys(clean).length) return null;

  if (!canEncrypt) return refuse("Notify.NoCrypto");
  let raw = s.enc ? await decryptJSON(s.enc) : {};
  if (!raw || typeof raw !== "object") {
    // Тот же ГМ мог войти и с другого устройства, где ключ есть: даём ему записать.
    if (!waited) {
      await new Promise((r) => setTimeout(r, 1500));
      if (getSession(sid)?.session.enc !== s.enc) return null;
      return _recordVote(sid, userId, scores, { openOnly, waited: true });
    }
    // Голоса не расшифровались (у ГМа в этом браузере другой ключ или его нет):
    // записать новый голос поверх — значит стереть все прежние. Отказываем.
    if (s.stats?.count) return refuse("Notify.KeyMismatch");
    raw = {}; // голосов ещё не было — терять нечего
  }
  raw[userId] = { scores: clean, overall: mean(Object.values(clean)), at: Date.now() };

  s.stats = statsFromRaw(raw, ch.criteria);
  s.enc = await encryptJSON(raw);

  await saveChapters(chapters);
  return hit;
}

/* --------------------------------------------------------- my (local) vote -- */

// Память браузера общая у всех, кто за ним входит, поэтому в ключе — пользователь.
const voteKey = (sid) => `${game.user.id}:${sid}`;

export function getMyVote(sid) {
  const all = game.settings.get(MODULE_ID, SETTING_MYVOTES) ?? {};
  return all[voteKey(sid)] ?? null;
}

export async function setMyVote(sid, scores) {
  const all = foundry.utils.deepClone(game.settings.get(MODULE_ID, SETTING_MYVOTES) ?? {});
  // Свои голоса за удалённые сессии больше не нужны.
  const live = new Set(getChapters().flatMap((c) => c.sessions.map((s) => voteKey(s.id))));
  for (const k of Object.keys(all)) if (k.startsWith(`${game.user.id}:`) && !live.has(k)) delete all[k];
  all[voteKey(sid)] = scores;
  await game.settings.set(MODULE_ID, SETTING_MYVOTES, all);
}

/* ------------------------------------------------------------------ stats -- */

export function fmtScore(n) {
  return n == null ? "—" : (Math.round(n * 10) / 10).toFixed(1);
}

/** Minimal HTML escaper for values interpolated into dialog/chat HTML strings. */
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* --------------------------------------------------------------- migration -- */

/**
 * ГМ при загрузке: главы-одиночки до 1.7.12 → главы с сессиями (logic.migrateChapter),
 * открытые голоса 0.1.x шифруются, пустым сессиям выдаётся пустой шифр.
 */
export const migrateLegacy = () => serial(async () => {
  if (!game.user?.isGM) return;
  const stored = game.settings.get(MODULE_ID, SETTING_CHAPTERS) ?? [];
  let changed = stored.some((c) => !Array.isArray(c?.sessions));
  const chapters = getChapters();
  if (canEncrypt) for (const ch of chapters) for (const s of ch.sessions) {
    if (s.votes && !s.enc) {
      s.stats = statsFromRaw(s.votes, ch.criteria);
      s.enc = await encryptJSON(s.votes);
      changed = true;
    } else if (!s.enc) {
      s.enc = await encryptJSON({});
      changed = true;
    }
    if (s.enc && s.votes) { delete s.votes; changed = true; }
  }
  if (changed) {
    await saveChapters(chapters);
    console.info(`${MODULE_ID} | chapters moved to the chapter → sessions layout`);
  }
});

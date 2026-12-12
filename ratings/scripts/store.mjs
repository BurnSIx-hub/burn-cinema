/**
 * Data layer for session-ratings.
 *
 * The world setting `chapters` holds, per chapter:
 *   - public meta (title, poster, description, number, status, criteria)
 *   - `stats`     : plaintext aggregate — count + per-criterion/overall averages,
 *                   the only rating data players can read
 *   - `enc`       : AES-GCM ciphertext of the identified per-user votes; only the
 *                   GM (who holds the key) can decrypt it
 *
 * Only the GM writes the world setting. Players submit votes over the socket.
 * A player's own vote is mirrored into a private client-scope setting (`myVotes`)
 * so they can see "you voted" and edit their vote without exposing anyone.
 */

import { canEncrypt, encryptJSON, decryptJSON } from "./crypto.mjs";

export const MODULE_ID = "session-ratings";
export const SETTING_CHAPTERS = "chapters";
export const SETTING_CRITERIA = "criteria";
export const SETTING_MYVOTES = "myVotes"; // client scope, this browser only
export const MAX_SCORE = 10;

export function i18n(key, data) {
  const full = `${MODULE_ID}.${key}`;
  return data ? game.i18n.format(full, data) : game.i18n.localize(full);
}

/** Configured criteria labels (comma separated in settings) → clean array. */
export function getCriteria() {
  const raw = game.settings.get(MODULE_ID, SETTING_CRITERIA) ?? "";
  const list = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : [i18n("Defaults.Overall")];
}

/** Full chapters array (a deep copy — safe to mutate before saving). */
export function getChapters() {
  const raw = game.settings.get(MODULE_ID, SETTING_CHAPTERS) ?? [];
  return foundry.utils.deepClone(raw);
}

export function getChapter(id) {
  return getChapters().find((c) => c.id === id) ?? null;
}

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

function emptyStats() {
  return { count: 0, overall: null, perCriterion: {} };
}

/** Create a draft chapter (not yet open for voting). GM only. */
export const createChapter = (opts) => serial(() => _createChapter(opts));
async function _createChapter({ title, poster = "", description = "" }) {
  const chapters = getChapters();
  const number = chapters.reduce((m, c) => Math.max(m, c.number ?? 0), 0) + 1;
  const chapter = {
    id: foundry.utils.randomID(),
    number,
    title: title?.trim() || i18n("Chapter.Untitled", { n: number }),
    poster: poster || "",
    description: description || "",
    createdAt: Date.now(),
    status: "draft", // draft → open → closed
    criteria: getCriteria(), // snapshot: a chapter keeps its own criteria set
    stats: emptyStats(),
    enc: canEncrypt ? await encryptJSON({}) : "" // encrypted { [userId]: { scores, overall, at } }
  };
  chapters.push(chapter);
  await saveChapters(chapters);
}

export const updateChapter = (id, patch) => serial(async () => {
  const chapters = getChapters();
  const ch = chapters.find((c) => c.id === id);
  if (!ch) return null;
  Object.assign(ch, patch);
  await saveChapters(chapters);
  return ch;
});

export const deleteChapter = (id) => serial(async () => {
  const chapters = getChapters().filter((c) => c.id !== id);
  await saveChapters(chapters);
});

export async function setStatus(id, status) {
  return updateChapter(id, { status });
}

/** Currently open-for-voting chapter, if any. */
export function getOpenChapter() {
  return getChapters().find((c) => c.status === "open") ?? null;
}

/** Decrypt the identified votes of one chapter. GM only; null if no/foreign key. */
export async function decryptVotes(chapter) {
  if (!chapter?.enc) return {};
  const raw = await decryptJSON(chapter.enc);
  return raw ?? null;
}

/**
 * Record (or replace) one user's vote. GM only — the write half of the socket
 * handshake. Decrypts the blob, updates it, recomputes public stats, re-encrypts.
 */
export const recordVote = (chapterId, userId, scores, opts) => serial(() => _recordVote(chapterId, userId, scores, opts));
let _toast = null;
/** Одно сообщение о незаписанном голосе, а не стопка: пять вечных заняли бы все места уведомлений. */
function refuse(key) {
  _toast?.remove?.();
  _toast = ui.notifications?.error(i18n(key), { permanent: true });
  return null;
}

async function _recordVote(chapterId, userId, scores, { openOnly = false, waited = false } = {}) {
  const chapters = getChapters();
  const ch = chapters.find((c) => c.id === chapterId);
  if (!ch) return null;
  if (openOnly && ch.status !== "open") return null; // голос игрока — только в открытую главу

  const clean = {};
  for (const label of ch.criteria) {
    const v = Number(scores?.[label]);
    if (Number.isFinite(v) && v >= 1) clean[label] = Math.min(MAX_SCORE, Math.round(v));
  }
  if (!Object.keys(clean).length) return null;

  if (!canEncrypt) return refuse("Notify.NoCrypto");
  let raw = ch.enc ? await decryptJSON(ch.enc) : {};
  if (!raw || typeof raw !== "object") {
    // Тот же ГМ мог войти и с другого устройства, где ключ есть: даём ему записать.
    if (!waited) {
      await new Promise((r) => setTimeout(r, 1500));
      if (getChapter(chapterId)?.enc !== ch.enc) return null;
      return _recordVote(chapterId, userId, scores, { openOnly, waited: true });
    }
    // Голоса не расшифровались (у ГМа в этом браузере другой ключ или его нет):
    // записать новый голос поверх — значит стереть все прежние. Отказываем.
    if (ch.stats?.count) return refuse("Notify.KeyMismatch");
    raw = {}; // голосов ещё не было — терять нечего
  }
  raw[userId] = { scores: clean, overall: mean(Object.values(clean)), at: Date.now() };

  ch.stats = computeStatsFromRaw(raw, ch.criteria);
  ch.enc = await encryptJSON(raw);

  await saveChapters(chapters);
  return ch;
}

/* --------------------------------------------------------- my (local) vote -- */

// Память браузера общая у всех, кто за ним входит, поэтому в ключе — пользователь.
const voteKey = (chapterId) => `${game.user.id}:${chapterId}`;

export function getMyVote(chapterId) {
  const all = game.settings.get(MODULE_ID, SETTING_MYVOTES) ?? {};
  return all[voteKey(chapterId)] ?? null;
}

export async function setMyVote(chapterId, scores) {
  const all = foundry.utils.deepClone(game.settings.get(MODULE_ID, SETTING_MYVOTES) ?? {});
  // Свои голоса за удалённые главы больше не нужны.
  const live = new Set(getChapters().map((c) => voteKey(c.id)));
  for (const k of Object.keys(all)) if (k.startsWith(`${game.user.id}:`) && !live.has(k)) delete all[k];
  all[voteKey(chapterId)] = scores;
  await game.settings.set(MODULE_ID, SETTING_MYVOTES, all);
}

/* ------------------------------------------------------------------ stats -- */

export function mean(nums) {
  const arr = nums.filter((n) => Number.isFinite(n));
  if (!arr.length) return null;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

/** Aggregate stats from decrypted raw votes. */
export function computeStatsFromRaw(raw, criteria) {
  const votes = Object.values(raw ?? {});
  const perCriterion = {};
  for (const label of criteria ?? []) {
    perCriterion[label] = mean(votes.map((v) => v.scores?.[label]));
  }
  return { count: votes.length, overall: mean(votes.map((v) => v.overall)), perCriterion };
}

/** Public stats for display (already plaintext on the chapter). */
export function publicStats(chapter) {
  return chapter?.stats ?? emptyStats();
}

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
 * One-time upgrade of pre-encryption chapters (0.1.x stored a plaintext `votes`
 * object). GM only. Encrypts the votes, fills in stats, drops the plaintext.
 */
export const migrateLegacy = () => serial(_migrateLegacy);
async function _migrateLegacy() {
  if (!game.user?.isGM || !canEncrypt) return;
  const chapters = getChapters();
  let migrated = 0;
  for (const ch of chapters) {
    if (ch.votes && !ch.enc) {
      ch.criteria ??= getCriteria();
      ch.stats = computeStatsFromRaw(ch.votes, ch.criteria);
      ch.enc = await encryptJSON(ch.votes);
      delete ch.votes;
      migrated++;
    } else if (!ch.enc) {
      ch.stats ??= emptyStats();
      ch.enc = await encryptJSON({});
      migrated++;
    }
  }
  if (migrated) {
    await saveChapters(chapters);
    console.info(`${MODULE_ID} | migrated ${migrated} chapter(s) to encrypted votes`);
  }
}

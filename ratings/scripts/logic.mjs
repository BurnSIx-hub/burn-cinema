/**
 * Чистая логика оценок — без Foundry, её гоняет tools/ratings-selftest.mjs.
 *
 * Глава: { id, number, title, poster, description, createdAt, status: "active"|"done",
 *          scale: 5|10, criteria: [label], sessions: [session], doneAt? }
 * Сессия: { id, number, createdAt, status: "open"|"closed", stats, enc }
 * В `enc` зашифровано { [userId]: { scores: {label: n}, overall, at } }.
 */

export const SCALES = [5, 10];
export const DEFAULT_SCALE = 10;
const LABEL_MAX = 40;

export const cleanScale = (n) => (SCALES.includes(Number(n)) ? Number(n) : DEFAULT_SCALE);

export function mean(nums) {
  const arr = (nums ?? []).filter((n) => Number.isFinite(n));
  if (!arr.length) return null;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

export const emptyStats = () => ({ count: 0, overall: null, perCriterion: {} });

export const cleanLabel = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);

/** Пустые выкинуть; повтор → { dup: имя }. */
export function checkCriteria(labels) {
  const out = [], seen = new Set();
  for (const raw of labels ?? []) {
    const l = cleanLabel(raw);
    if (!l) continue;
    const k = l.toLowerCase();
    if (seen.has(k)) return { list: out, dup: l };
    seen.add(k);
    out.push(l);
  }
  return { list: out, dup: null };
}

/** Голос игрока → только критерии главы, целые 1..scale. */
export function cleanScores(scores, criteria, scale) {
  const clean = {};
  for (const label of criteria ?? []) {
    const v = Number(scores?.[label]);
    if (Number.isFinite(v) && v >= 1) clean[label] = Math.min(scale, Math.round(v));
  }
  return clean;
}

export function statsFromRaw(raw, criteria) {
  const votes = Object.values(raw ?? {});
  const perCriterion = {};
  for (const label of criteria ?? []) perCriterion[label] = mean(votes.map((v) => v.scores?.[label]));
  return { count: votes.length, overall: mean(votes.map((v) => v.overall)), perCriterion };
}

/** Сессии, которые идут в итог главы: закрытые и с голосами. */
export const scoredSessions = (ch) => (ch?.sessions ?? []).filter((s) => s.status === "closed" && s.stats?.count > 0);

/** Итог главы — среднее оценок сессий, у каждой сессии одинаковый вес. */
export function chapterStats(ch) {
  const ss = scoredSessions(ch);
  const perCriterion = {};
  for (const label of ch?.criteria ?? []) perCriterion[label] = mean(ss.map((s) => s.stats.perCriterion?.[label]));
  return { sessions: ss.length, overall: mean(ss.map((s) => s.stats.overall)), perCriterion };
}

/**
 * Правка критериев поверх голосов. `map`: прежнее имя → новое (или null — удалён).
 * Оценки по удалённым пропадают, итог голоса пересчитывается; голос без оценок уходит.
 */
export function remapRaw(raw, map) {
  const out = {};
  for (const [uid, vote] of Object.entries(raw ?? {})) {
    const scores = {};
    for (const [label, v] of Object.entries(vote?.scores ?? {})) {
      const to = Object.hasOwn(map, label) ? map[label] : label;
      if (to) scores[to] = v;
    }
    const vals = Object.values(scores);
    if (!vals.length) continue;
    out[uid] = { ...vote, scores, overall: mean(vals) };
  }
  return out;
}

/** Сколько оценок стоит у каждого критерия во всех расшифрованных сессиях. */
export function countByLabel(raws) {
  const n = {};
  for (const raw of raws) for (const vote of Object.values(raw ?? {}))
    for (const label of Object.keys(vote?.scores ?? {})) n[label] = (n[label] ?? 0) + 1;
  return n;
}

/**
 * Глава до 1.7.12 была одной сессией: { status: draft|open|closed, stats, enc, votes? }.
 * Её id становится и id сессии — так «вы проголосовали» в браузерах игроков остаётся верным.
 */
export function migrateChapter(old) {
  if (Array.isArray(old?.sessions)) return { ...old, scale: cleanScale(old.scale), status: old.status === "done" ? "done" : "active" };
  const { stats, enc, votes, status, ...rest } = old ?? {};
  const session = {
    id: old.id, number: 1, createdAt: old.createdAt ?? 0,
    status: status === "open" ? "open" : "closed",
    stats: stats ?? emptyStats(), enc: enc ?? ""
  };
  if (votes) session.votes = votes; // открытые голоса 0.1.x — шифрует ГМ при загрузке
  const has = status === "open" || session.stats.count > 0 || (votes && Object.keys(votes).length);
  const sessions = status === "draft" || !has ? [] : [session];
  return {
    ...rest, scale: DEFAULT_SCALE, sessions,
    status: status === "closed" && sessions.length ? "done" : "active"
  };
}

export function findSession(chapters, sid) {
  for (const chapter of chapters ?? []) {
    const session = chapter.sessions?.find((s) => s.id === sid);
    if (session) return { chapter, session };
  }
  return null;
}

export function findOpen(chapters) {
  for (const chapter of chapters ?? []) {
    const session = chapter.sessions?.find((s) => s.status === "open");
    if (session) return { chapter, session };
  }
  return null;
}

/** Есть ли у главы голоса — тогда шкалу не сменить (голоса записаны в прежней). */
export const hasVotes = (ch) => (ch?.sessions ?? []).some((s) => s.stats?.count > 0);

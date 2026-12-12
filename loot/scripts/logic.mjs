/**
 * 🔥 Добыча — чистая логика без Foundry (грузится и в node, tools/loot-selftest.mjs).
 *
 * Добыча тела делится на две части:
 *  - публичная, флаг токена flags.burn-cinema.loot: {key, harvest, left, check, done, tried}.
 *    Её видит любой клиент, поэтому о спрятанном она не говорит ничего;
 *  - секретная запись (record) в файле ГМа: вещи, монеты, сложности.
 */

export const MODULE_ID = "burn-cinema";
export const FLAG = "loot";
export const STORE_DIR = "burn-loot-secret";
export const STORE_VERSION = 1;
export const DENOMS = Object.freeze(["cp", "sp", "ep", "gp", "pp"]);

const KEY_RE = /^[0-9a-f]{16}$/;
const int = (v, d, min = 0, max = 1e9) => {
  const n = Math.round(Number(v));
  return v !== null && v !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const str = (v) => (typeof v === "string" ? v : "");

export function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const newKey = () => randomHex(8);
export const isKey = (k) => typeof k === "string" && KEY_RE.test(k);

export const filePrefix = (worldId) => `loot-${String(worldId).replace(/[^A-Za-z0-9_-]/g, "_")}-`;
export const newFileName = (worldId) => `${filePrefix(worldId)}${randomHex(16)}.json`;
/** Файл именно этого мира: после префикса ровно 32 hex (мир «a» не берёт файлы мира «a-b»). */
export function isWorldFile(name, worldId) {
  const p = filePrefix(worldId);
  return name.startsWith(p) && /^[0-9a-f]{32}\.json$/.test(name.slice(p.length));
}

/* ─────────────────────────────── Запись ──────────────────────────────── */

export function normalizeItem(src = {}) {
  const s = src ?? {};
  const qty = int(s.qty, 1, 1);
  let data = s.data && typeof s.data === "object" ? s.data : {};
  let unident = !!s.unident;
  // Вещь уже неопознана в Foundry (снаряжение моба, перетащенная из листа):
  // признак переезжает в свой флаг, иначе игрок увидел бы настоящее имя,
  // а переключатель ГМа показывал бы «опознано».
  if (data.system?.identified === false) {
    unident = true;
    data = { ...data, system: { ...data.system, identified: true } };
  }
  return {
    id: str(s.id) || randomHex(6),
    data,
    qty,
    check: !!s.check,       // false — видно сразу
    dc: int(s.dc, 12, 0, 40),
    clue: !!s.clue,
    unident,
    eq: !!s.eq,             // было надето на мобе
    broken: !!s.broken,
    found: !!s.found,
    spoiled: !!s.spoiled,
    taken: !!s.taken,
    auto: !!s.auto          // положил «Раскидать»: новый расклад её заменит
  };
}

export function normalizeRecord(src = {}) {
  const s = src ?? {};
  const c = s.coins ?? {}, k = s.check ?? {}, e = s.equip ?? {};
  const now = int(c.now, 0);
  const max = Math.max(now, int(c.max, 0));
  return {
    coins: {
      den: DENOMS.includes(c.den) ? c.den : "gp", now, max,
      found: Math.min(max, Math.max(now, int(c.found, now))),
      taken: int(c.taken, 0),
      hand: !!c.hand        // число вписал ГМ: «Раскидать» его не меняет
    },
    items: Array.isArray(s.items) ? s.items.map(normalizeItem) : [],
    check: { on: k.on !== false, skill: str(k.skill) || "prc", dc: int(k.dc, 12, 0, 40), hand: !!k.hand },
    harvest: !!s.harvest,
    split: s.split !== false,
    equip: { on: e.on !== false, pct: int(e.pct, 0, 0, 100), rolled: !!e.rolled }
  };
}

/** Участвует ли вещь вообще: надетое падает только при включённой настройке. */
export const isActive = (rec, it) => !it.eq || rec.equip.on;

/** При разделке нет проверки — всё видно сразу: иначе вещь было бы не достать. */
export function isVisible(rec, it) {
  if (!isActive(rec, it) || it.taken || it.spoiled) return false;
  return it.found || !it.check || !rec.check.on;
}

export function coinsLeft(rec) {
  const total = rec.check.on ? rec.coins.found : rec.coins.max;
  return Math.max(0, total - rec.coins.taken);
}

export const visibleItems = (rec) => rec.items.filter((it) => isVisible(rec, it));
export const hasVisible = (rec) => coinsLeft(rec) > 0 || visibleItems(rec).length > 0;

/** Сколько монет открывает бросок: успех — все, провал — часть по недобору. */
export function scaleCoins(rec, total) {
  const { now, max } = rec.coins;
  const dc = rec.check.dc;
  const frac = total >= dc ? 1 : Math.max(0, (total - (dc - 10)) / 10);
  return now + Math.floor((max - now) * Math.min(1, frac));
}

/** Бросок обыска или разделки. Возвращает новую запись и что открылось. */
export function applyRoll(src, total) {
  const rec = normalizeRecord(src);
  const t = Number.isFinite(Number(total)) ? Number(total) : -Infinity;
  const found = [], spoiled = [];
  for (const it of rec.items) {
    if (!isActive(rec, it) || !it.check || it.taken || it.found || it.spoiled) continue;
    if (t >= it.dc) { it.found = true; found.push(it); }
    else if (rec.harvest) { it.spoiled = true; spoiled.push(it); }
  }
  const before = rec.coins.found;
  if (Number.isFinite(t)) rec.coins.found = Math.max(before, scaleCoins(rec, t));
  return { rec, found, spoiled, coins: rec.coins.found - before };
}

/** Бросок поломки надетого — один раз, при первом обыске. rnd() → [0,1). */
export function rollBroken(src, rnd = Math.random) {
  const rec = normalizeRecord(src);
  if (rec.equip.rolled) return { rec, changed: false };
  for (const it of rec.items) if (it.eq && !it.taken) it.broken = rnd() * 100 < rec.equip.pct;
  rec.equip.rolled = true;
  return { rec, changed: true };
}

/** Вернуть добычу на место: обыска как не было. */
export function resetRecord(src) {
  const rec = normalizeRecord(src);
  for (const it of rec.items) it.found = it.spoiled = it.taken = it.broken = false;
  rec.coins.found = rec.coins.now;
  rec.coins.taken = 0;
  rec.equip.rolled = false;
  return rec;
}

/** Публичная часть для флага токена. О спрятанном не говорит. */
export function publicState(key, src) {
  const rec = normalizeRecord(src);
  return { key, harvest: rec.harvest, left: hasVisible(rec), check: rec.check.on };
}

/** Вкладка окна ГМа: "none" — пусто, "has" — есть что взять (и спрятанное), "done" — всё взято. */
export function bodyTab(src) {
  if (!src) return "none";
  const rec = normalizeRecord(src);
  if (!rec.items.length && !rec.coins.max) return "none";
  const rest = rec.items.some((it) => isActive(rec, it) && !it.taken && !it.spoiled) || rec.coins.max > rec.coins.taken;
  return rest ? "has" : "done";
}

/** Что покажет курсор игроку: null — обычный, иначе "loot" | "skin". */
export function bodyMode(flag, actorId) {
  if (!flag || !isKey(flag.key)) return null;
  const tried = flag.harvest ? Object.keys(flag.tried ?? {}).length > 0 : !!flag.tried?.[actorId];
  const canRoll = !!flag.check && !tried;
  if (flag.left && (!flag.harvest || !canRoll)) return "loot";
  if (!canRoll) return null;
  return flag.harvest ? "skin" : "loot";
}

/** Делёж: поровну, остаток — тому, кто взял. → {actorId: n} */
export function splitCoins(total, actorIds, takerId, even = true) {
  const ids = [...new Set([takerId, ...(even ? actorIds : [])])].filter(Boolean);
  const each = Math.floor(total / ids.length);
  const out = Object.fromEntries(ids.map((id) => [id, each]));
  out[takerId] += total - each * ids.length;
  for (const id of ids) if (!out[id]) delete out[id];
  return out;
}

/** Расстояние между рамками токенов в клетках: вплотную (и наискосок) — 1, внахлёст — 0. */
export function squaresBetween(a, b, size) {
  const dx = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width));
  const dy = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));
  const over = a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
  if (over) return 0;
  return Math.floor(Math.max(dx, dy) / size + 1 + 1e-6);
}

/** Редкость: dnd5e 6.1 хранит набор rarities, раньше была строка rarity. */
export function rarityOf(data) {
  const s = data?.system ?? {};
  const list = Array.isArray(s.rarities) ? s.rarities : [];
  return list[0] ?? (typeof s.rarity === "string" ? s.rarity : "");
}

/* ─────────────────────────────── Файл ────────────────────────────────── */

/** Сколько держим запись тела, которого нет ни на одной сцене: удалённый токен вернут через Ctrl+Z. */
export const GONE_MS = 30 * 24 * 3600 * 1000;

/**
 * Разобрать файл → {bodies, gone}. Нечитаемый файл — ошибка, а не пустой набор:
 * иначе следующая запись затёрла бы всю добычу мира.
 */
export function readFile(json) {
  let d = json;
  if (typeof json === "string") {
    try { d = JSON.parse(json); } catch { throw new Error("Добыча: файл хранилища повреждён — запись остановлена, чтобы не стереть добычу"); }
  }
  if (!d || typeof d !== "object") throw new Error("Добыча: файл хранилища повреждён — запись остановлена, чтобы не стереть добычу");
  const bodies = {}, gone = {};
  for (const [k, v] of Object.entries(d.bodies ?? {})) {
    if (isKey(k) && v && typeof v === "object") bodies[k] = normalizeRecord(v);
  }
  for (const [k, t] of Object.entries(d.gone ?? {})) {
    if (bodies[k] && Number.isFinite(Number(t))) gone[k] = Number(t);
  }
  return { bodies, gone };
}

export const parseFile = (json) => readFile(json).bodies;

/**
 * Файл для записи. Записи тел, которых нет на сценах, держим GONE_MS с момента,
 * как их не стало (gone), потом выбрасываем.
 */
export function buildFile(bodies, used, gone = {}, now = Date.now()) {
  const out = {}, away = {};
  for (const k of Object.keys(bodies).sort()) {
    if (!isKey(k) || !bodies[k]) continue;
    if (used.has(k)) { out[k] = normalizeRecord(bodies[k]); continue; }
    const since = Number(gone[k]) || now;
    if (now - since >= GONE_MS) continue;
    out[k] = normalizeRecord(bodies[k]);
    away[k] = since;
  }
  return { version: STORE_VERSION, bodies: out, gone: away };
}

/** Вещь для персонажа: без чужих id, не надета, не настроена. */
export function itemForActor(it, { brokenSuffix = "", unidentName = "" } = {}) {
  const d = structuredClone(it.data);
  for (const k of ["_id", "folder", "sort", "ownership", "_stats"]) delete d[k];
  d.system ??= {};
  d.system.quantity = it.qty;
  delete d.system.container;
  if ("equipped" in d.system) d.system.equipped = false;
  if ("attuned" in d.system) d.system.attuned = false;
  if (it.broken) {
    d.name = `${d.name} ${brokenSuffix}`.trim();
    if (d.system.price?.value) d.system.price.value = Math.floor(d.system.price.value / 2);
  }
  if (it.unident) {
    d.system.identified = false;
    d.system.unidentified ??= {};
    d.system.unidentified.name ||= unidentName;
  }
  d.flags ??= {};
  if (it.clue) d.flags[MODULE_ID] = { ...(d.flags[MODULE_ID] ?? {}), clue: true };
  return d;
}

/**
 * 🔥 Осмотр предметов — чистая логика без Foundry.
 * Этот файл грузится и в браузере, и в node (tools/inspect-selftest.mjs),
 * поэтому здесь нет обращений к game, canvas, CONFIG и DOM.
 */

export const MODULE_ID = "burn-cinema";
export const BEHAVIOR_TYPE = `${MODULE_ID}.inspect`;
export const FLAG_SEEN = "inspectSeen";

/** Кому показывать текст. */
export const VISIBILITY = Object.freeze({ SELF: "self", ALL: "all", CHAT: "chat" });
/** Как ведёт себя повторный осмотр. */
export const REPEAT = Object.freeze({ ALWAYS: "always", REMEMBER: "remember", ONCE: "once" });
/** Нужна ли проверка навыка. */
export const CHECK = Object.freeze({ NONE: "none", ROLL: "roll", PASSIVE: "passive" });
/** Итог осмотра. */
export const OUTCOME = Object.freeze({ PLAIN: "plain", SUCCESS: "success", FAIL: "fail" });
/** К чему привязана зона: "" — сама по себе, стена, дверь, токен. */
export const TARGET = Object.freeze({ NONE: "", WALL: "wall", DOOR: "door", TOKEN: "token" });
/** Что делает проверка: осмотреть или прислушаться. */
export const ACT = Object.freeze({ LOOK: "look", LISTEN: "listen" });

/** Главное состояние зоны: единственное у предмета, «закрыта» у двери, «мёртв» у токена. */
export const MAIN = "main";
/** Состояния по виду привязки, главное первым. */
export const STATES = Object.freeze({
  [TARGET.NONE]: Object.freeze([MAIN]),
  [TARGET.WALL]: Object.freeze([MAIN, "found"]),
  [TARGET.DOOR]: Object.freeze([MAIN, "locked", "open"]),
  [TARGET.TOKEN]: Object.freeze([MAIN, "alive"])
});
/** Проверка зоны старого вида (checkMode в system): под этим id помнится её итог. */
export const OLD_CHECK = "c0";

/**
 * Значения system по умолчанию — публичная часть зоны, она лежит в регионе
 * и уходит всем клиентам. Тексты сюда не входят (см. SECRET_DEFAULTS).
 * Описано в inspect/FORMAT.md.
 */
export const DEFAULTS = Object.freeze({
  textKey: "",
  title: "",
  checkMode: CHECK.NONE,
  skill: "prc",
  dc: 12,
  visibility: VISIBILITY.SELF,
  range: 0,
  repeat: REPEAT.REMEMBER,
  sound: "",
  duration: 0,
  target: Object.freeze({ kind: TARGET.NONE, walls: Object.freeze([]) }),
  states: Object.freeze([])
});

/** Секретная часть зоны — живёт только в файле хранилища, игрокам не уходит. */
export const SECRET_DEFAULTS = Object.freeze({ text: "", textFail: "", gmNote: "" });
export const SECRET_FIELDS = Object.freeze(Object.keys(SECRET_DEFAULTS));

/** Блик для внимательных: от какого пассивного Восприятия и с какого расстояния. */
export const GLINT = Object.freeze({ dc: 14, range: 15 });

/** Папка хранилища текстов в источнике «data». Список файлов в ней сервер
 * отдаёт только пользователям с правом FILES_BROWSE. */
export const STORE_DIR = "burn-inspect-secret";
export const STORE_VERSION = 1;

const pickEnum = (v, en, d) => (Object.values(en).includes(v) ? v : d);
const num = (v, d, min = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, n) : d;
};
const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ID_RE = /^[A-Za-z0-9]{1,16}$/;
const obj = (v) => (v && typeof v === "object" ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);

/** Пустой ли текст: разметка без слов и картинок — тоже пусто. */
export function isBlank(html) {
  const s = str(html);
  if (/<(img|video|audio|iframe|hr|table)\b/i.test(s)) return false;
  return !s.replace(/<[^>]*>/g, "").replace(/&nbsp;|\u00a0|\u200b/g, " ").trim();
}

function normalizeCheck(c) {
  if (!ID_RE.test(str(c?.id))) return null;
  return {
    id: c.id,
    act: pickEnum(c.act, ACT, ACT.LOOK),
    skill: str(c.skill).trim() || DEFAULTS.skill,
    mode: c.mode === CHECK.PASSIVE ? CHECK.PASSIVE : CHECK.ROLL,
    dc: Math.round(num(c.dc, DEFAULTS.dc, 0))
  };
}

function normalizeStates(src, kind) {
  const out = [];
  for (const id of STATES[kind]) {
    const st = list(src).find((x) => x?.id === id);
    if (!st) continue;
    const seen = new Set();
    const checks = list(st.checks).map(normalizeCheck).filter((c) => c && !seen.has(c.id) && seen.add(c.id));
    if (st.intro === true || checks.length) out.push({ id, intro: st.intro === true, checks });
  }
  return out;
}

/**
 * Приводит произвольный объект (выгрузка Картографа, старая версия, ручной
 * JSON) к полному набору публичных полей с допустимыми значениями.
 * Тексты (text, textFail, gmNote) отбрасываются.
 */
export function normalizeSystem(src = {}) {
  const s = src ?? {};
  const key = str(s.textKey).trim();
  const kind = pickEnum(s.target?.kind, TARGET, TARGET.NONE);
  return {
    textKey: KEY_RE.test(key) ? key : "",
    title: str(s.title).trim(),
    checkMode: pickEnum(s.checkMode, CHECK, DEFAULTS.checkMode),
    skill: str(s.skill).trim() || DEFAULTS.skill,
    dc: Math.round(num(s.dc, DEFAULTS.dc, 0)),
    visibility: pickEnum(s.visibility, VISIBILITY, DEFAULTS.visibility),
    range: num(s.range, DEFAULTS.range, 0),
    repeat: pickEnum(s.repeat, REPEAT, DEFAULTS.repeat),
    sound: str(s.sound).trim(),
    duration: num(s.duration, DEFAULTS.duration, 0),
    target: { kind, walls: [...new Set(list(s.target?.walls).filter((w) => typeof w === "string" && w))] },
    states: normalizeStates(s.states, kind)
  };
}

/** Секретные тексты зоны с допустимыми значениями. */
export function normalizeSecret(src = {}) {
  const s = src ?? {};
  const out = { text: str(s.text), textFail: str(s.textFail), gmNote: str(s.gmNote) };
  const states = {};
  for (const [id, st] of Object.entries(obj(s.states))) {
    if (!ID_RE.test(id)) continue;
    const checks = {};
    for (const [cid, c] of Object.entries(obj(st?.checks))) {
      if (ID_RE.test(cid)) checks[cid] = { ok: str(c?.ok), fail: str(c?.fail) };
    }
    states[id] = { text: str(st?.text), reveal: st?.reveal === true, checks };
  }
  // У зон старого вида и выгрузок Картографа состояний нет — поля в файле тоже
  if (Object.keys(states).length) out.states = states;
  if (s.glint && typeof s.glint === "object") {
    out.glint = { dc: Math.min(40, Math.round(num(s.glint.dc, GLINT.dc))), range: num(s.glint.range, GLINT.range) };
  }
  return out;
}

/** Есть ли в объекте хоть один непустой текст (для перевода зон 1.3.0). */
export function hasSecret(src) {
  return !!src && SECRET_FIELDS.some((f) => typeof src[f] === "string" && src[f].trim());
}

/** Случайная строка из hex-цифр: bytes байт энтропии. */
export function randomHex(bytes = 16) {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Ключ текстов зоны (system.textKey): 16 hex = 64 бита, уникален между мирами. */
export const newTextKey = () => randomHex(8);
export const isTextKey = (k) => typeof k === "string" && KEY_RE.test(k);

/** Имя главного файла мира: префикс по id мира + 128 бит случайности. */
export const worldFilePrefix = (worldId) => `world-${String(worldId).replace(/[^A-Za-z0-9_-]/g, "_")}-`;
/** Файл именно этого мира: мир «para» не берёт файлы мира «para-test». */
export function isWorldFile(name, worldId) {
  const p = worldFilePrefix(worldId);
  return name.startsWith(p) && /^[0-9a-f]{32}\.json$/.test(name.slice(p.length));
}
export const newWorldFileName = (worldId) => `${worldFilePrefix(worldId)}${randomHex(16)}.json`;

/** Разбирает содержимое файла хранилища; мусор — пустой набор. */
export function parseStoreFile(json) {
  let data = json;
  if (typeof json === "string") {
    try { data = JSON.parse(json); } catch { return {}; }
  }
  const zones = data && typeof data === "object" ? data.zones : null;
  if (!zones || typeof zones !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(zones)) {
    if (!isTextKey(k) || !v || typeof v !== "object") continue;
    out[k] = normalizeSecret(v);
  }
  return out;
}

const sameSecret = (a, b) => JSON.stringify(normalizeSecret(a)) === JSON.stringify(normalizeSecret(b));

/**
 * Сводит файлы хранилища в один набор. Файл мира главнее остальных (выгрузки
 * Картографа и пр.), но только для зон, которые ГМ правил в Foundry: они
 * перечислены в нём в edited. Остальные тексты лежат там копией, и свежая
 * выгрузка их обновляет. В файлах без этого списка правленым считается всё,
 * что отличается от выгрузки.
 * @param {{name: string, data: object|string}[]} files
 * @param {string} worldId
 * @returns {{zones: Record<string, object>, mainFile: string|null, edited: Set<string>, kept: Set<string>}}
 *   kept — ключи, которые уже лежат в файле мира
 */
export function mergeStore(files, worldId) {
  const list = [...files].sort((a, b) => a.name.localeCompare(b.name));
  const zones = {};
  for (const f of list) if (!isWorldFile(f.name, worldId)) Object.assign(zones, parseStoreFile(f.data));
  const edited = new Set(), kept = new Set();
  let mainFile = null;
  for (const f of list) {
    if (!isWorldFile(f.name, worldId)) continue;
    mainFile = f.name;
    const marks = editedKeys(f.data);
    for (const [k, v] of Object.entries(parseStoreFile(f.data))) {
      kept.add(k);
      const ext = zones[k];
      if (marks ? marks.has(k) : !ext || !sameSecret(ext, v)) edited.add(k);
      if (!ext || edited.has(k)) zones[k] = v;
    }
  }
  return { zones, mainFile, edited, kept };
}

/** Список edited из файла мира; null — файл старый, списка нет. */
function editedKeys(json) {
  try {
    const list = (typeof json === "string" ? JSON.parse(json) : json)?.edited;
    return Array.isArray(list) ? new Set(list) : null;
  } catch { return null; }
}

/** Содержимое главного файла мира: тексты по ключам keys, edited — правленые в Foundry. */
export function buildStoreFile(zones, keys, edited = new Set()) {
  const out = {};
  for (const k of [...keys].sort()) {
    if (zones[k] && isTextKey(k)) out[k] = normalizeSecret(zones[k]);
  }
  return { version: STORE_VERSION, zones: out, edited: [...edited].filter((k) => k in out).sort() };
}

/** Ключ памяти осмотра: персонаж, иначе токен, иначе пользователь. */
export function memoryKey({ actorId, tokenId, userId } = {}) {
  if (actorId) return `a_${actorId}`;
  if (tokenId) return `t_${tokenId}`;
  return `u_${userId ?? "x"}`;
}

/* ───────────────────────── Состояния и проверки ──────────────────────────── */

/**
 * Публичные состояния зоны. У зоны старого вида (и у выгрузки Картографа) поля
 * states нет: её единственная проверка лежит в checkMode, skill и dc.
 */
export function statesOf(sys) {
  const s = normalizeSystem(sys);
  if (s.states.length) return s.states;
  if (s.checkMode === CHECK.NONE) return [{ id: MAIN, intro: true, checks: [] }];
  return [{ id: MAIN, intro: false, checks: [{ id: OLD_CHECK, act: ACT.LOOK, skill: s.skill, mode: s.checkMode, dc: s.dc }] }];
}

/**
 * Какой текст действует сейчас. now — что с предметом на деле ("main", "locked",
 * "open", "found", "alive"). Не заданное у двери и стены берётся от главного;
 * у токена запасного нет: без текста для живого осматривать живого нельзя.
 * @returns {{id: string, intro: boolean, checks: object[]}|null}
 */
export function stateFor(sys, now = MAIN) {
  const { target, states: own } = normalizeSystem(sys);
  if (target.kind === TARGET.TOKEN) return own.find((x) => x.id === now) ?? null;
  const states = statesOf(sys);
  const st = states.find((x) => x.id === now) ?? states.find((x) => x.id === MAIN) ?? null;
  // У распахнутой двери прислушиваться не к чему
  if (!st || now !== "open") return st;
  const checks = st.checks.filter((c) => c.act !== ACT.LISTEN);
  return st.intro || checks.length ? { ...st, checks } : null;
}

/** Тексты состояния: {text, reveal, checks: {id: {ok, fail}}}. */
export function secretFor(sys, secret, stateId = MAIN) {
  const sec = normalizeSecret(secret);
  const old = !normalizeSystem(sys).states.length;
  if (!old && sec.states) return sec.states[stateId] ?? { text: "", reveal: false, checks: {} };
  if (stateId !== MAIN) return { text: "", reveal: false, checks: {} };
  const checked = statesOf(sys)[0]?.checks[0];
  return checked
    ? { text: "", reveal: false, checks: { [checked.id]: { ok: sec.text, fail: sec.textFail } } }
    : { text: sec.text, reveal: false, checks: {} };
}

const known = (o) => (o === OUTCOME.SUCCESS || o === OUTCOME.FAIL ? o : null);

/** Запомненный итог проверки. Память до 1.7.0 хранила один итог на зону — поле o. */
export function seenOutcome(seen, stateId, checkId) {
  return known(seen?.c?.[`${stateId}_${checkId}`])
    ?? (stateId === MAIN && checkId === OLD_CHECK ? known(seen?.o) : null);
}

/** Смотрел ли персонаж зону в этом состоянии. */
export function seenState(seen, stateId) {
  return !!seen?.s?.[stateId] || (stateId === MAIN && !!seen?.o);
}

/** Запомненные итоги всех проверок состояния: {id: итог}. */
export function rememberedOf(sys, state, seen) {
  const out = {};
  if (!seen || normalizeSystem(sys).repeat === REPEAT.ALWAYS) return out;
  for (const c of state.checks) {
    const o = seenOutcome(seen, state.id, c.id);
    if (o) out[c.id] = o;
  }
  return out;
}

/**
 * Что делать со щелчком.
 * @returns {{allowed: boolean, roll: object|null}} roll — проверка, которую
 *   бросают сразу: она одна, а «Видно сразу» пусто, показать до броска нечего.
 */
export function planInspection(sys, state, seen) {
  if (!state) return { allowed: false, roll: null };
  const done = rememberedOf(sys, state, seen);
  const pending = state.checks.filter((c) => !done[c.id]);
  if (normalizeSystem(sys).repeat === REPEAT.ONCE && seenState(seen, state.id) && !pending.length) return { allowed: false, roll: null };
  const one = !state.intro && state.checks.length === 1 ? pending[0] : null;
  return { allowed: true, roll: one?.mode === CHECK.ROLL && one.act === ACT.LOOK ? one : null };
}

/** Итог проверки по броску или пассивному значению. */
export function resolveCheck(check, value) {
  return value !== null && value !== "" && Number.isFinite(Number(value)) && Number(value) >= check.dc ? OUTCOME.SUCCESS : OUTCOME.FAIL;
}

/**
 * Что написать в плашке.
 * @param {object} state — из stateFor
 * @param {object} texts — из secretFor
 * @param {Record<string, string>} outcomes — итоги проверок
 * @returns {{parts: {id, html, check, outcome}[], pending: object[]}}
 *   check у части пуст — это «Видно сразу»; html пуст — показать запасной текст;
 *   pending — проверки, которые игрок ещё может бросить.
 */
export function composeView(state, texts, outcomes = {}) {
  const parts = [], pending = [];
  if (!isBlank(texts.text)) parts.push({ id: "intro", html: texts.text, check: null, outcome: OUTCOME.PLAIN });
  let silent = null;
  for (const c of state.checks) {
    const o = known(outcomes[c.id]);
    if (!o) {
      if (c.mode === CHECK.ROLL) pending.push(c);
      continue;
    }
    const t = texts.checks?.[c.id] ?? {};
    const html = o === OUTCOME.SUCCESS ? t.ok : t.fail;
    const part = { id: c.id, html: isBlank(html) ? "" : html, check: c, outcome: o };
    // Пассивную проверку игрок не бросал: о её провале без текста молчим
    if (c.mode === CHECK.PASSIVE && o === OUTCOME.FAIL && !part.html) silent = part;
    else parts.push(part);
  }
  if (!parts.length && !pending.length) parts.push(silent ?? { id: "intro", html: "", check: null, outcome: OUTCOME.PLAIN });
  return { parts, pending };
}

/** Обновление памяти после осмотра: плоские пути внутри записи персонажа. */
export function memoryUpdate(stateId, outcomes) {
  const out = { [`s.${stateId}`]: 1 };
  for (const [id, o] of Object.entries(outcomes)) out[`c.${stateId}_${id}`] = o;
  return out;
}

/* ───────────────────────── Правка в окне Мастера ─────────────────────────── */

export const newCheckId = () => `c${randomHex(3)}`;

/** Зона одним объектом, публичное вместе с текстами, — так её правит окно. */
export function toModel(sys, secret) {
  const s = normalizeSystem(sys), sec = normalizeSecret(secret);
  const states = {};
  for (const id of STATES[s.target.kind]) {
    const pub = statesOf(s).find((x) => x.id === id);
    const t = secretFor(s, secret, id);
    states[id] = {
      text: t.text, reveal: t.reveal,
      checks: (pub?.checks ?? []).map((c) => ({ ...c, ok: t.checks[c.id]?.ok ?? "", fail: t.checks[c.id]?.fail ?? "" }))
    };
  }
  return {
    title: s.title, visibility: s.visibility, range: s.range, repeat: s.repeat, sound: s.sound, duration: s.duration,
    target: s.target, states, gmNote: sec.gmNote, glint: { on: !!sec.glint, ...(sec.glint ?? GLINT) }
  };
}

/**
 * Обратно: публичная часть и тексты. Поля старого вида (checkMode, text…)
 * заполняются по главному состоянию: их читают Картограф и прежние версии.
 */
export function fromModel(model, textKey) {
  const kind = pickEnum(model.target?.kind, TARGET, TARGET.NONE);
  const states = [], texts = {};
  for (const id of STATES[kind]) {
    const st = model.states?.[id];
    if (!st) continue;
    const intro = !isBlank(st.text);
    if (!intro && !st.checks.length && !st.reveal) continue;
    if (intro || st.checks.length) states.push({ id, intro, checks: st.checks });
    texts[id] = {
      text: intro ? st.text : "", reveal: st.reveal,
      checks: Object.fromEntries(st.checks.map((c) => [c.id, { ok: isBlank(c.ok) ? "" : c.ok, fail: isBlank(c.fail) ? "" : c.fail }]))
    };
  }
  const main = states.find((x) => x.id === MAIN);
  const one = main && !main.intro && main.checks[0]?.act === ACT.LOOK ? main.checks[0] : null;
  const t = texts[MAIN];
  return {
    system: normalizeSystem({
      ...model, textKey, states,
      checkMode: one?.mode ?? CHECK.NONE, skill: one?.skill ?? DEFAULTS.skill, dc: one?.dc ?? DEFAULTS.dc
    }),
    secret: normalizeSecret({
      text: one ? t.checks[one.id].ok : t?.text ?? "", textFail: one ? t.checks[one.id].fail : "",
      gmNote: isBlank(model.gmNote) ? "" : model.gmNote, states: texts, glint: model.glint?.on ? model.glint : null
    })
  };
}

/**
 * Кому слать плашку.
 * @param {object} sys
 * @param {string} userId  — кто кликнул
 * @param {string[]} allUserIds — активные пользователи
 * @returns {{users: string[], chat: boolean}}
 */
export function targetsFor(sys, userId, allUserIds = []) {
  const s = normalizeSystem(sys);
  if (s.visibility === VISIBILITY.ALL) return { users: [...new Set([userId, ...allUserIds])], chat: false };
  return { users: [userId], chat: s.visibility === VISIBILITY.CHAT };
}

/* ------------------------------ Геометрия -------------------------------- */

/** Расстояние от точки до отрезка, px. */
export function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx, y = ay + t * dy;
  return Math.hypot(px - x, py - y);
}

/** Точка внутри многоугольника (плоский массив [x0,y0,x1,y1,…]). */
export function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

/**
 * Расстояние от точки до набора многоугольников, px; 0 — точка внутри.
 * @param {{points: number[], isPositive?: boolean}[]} polys
 */
export function distToPolygons(x, y, polys) {
  let best = Infinity;
  let inside = false;
  for (const p of polys) {
    const pts = p.points;
    if (!pts || pts.length < 6) continue;
    if (pointInPolygon(x, y, pts)) {
      // Дыра (isPositive === false) вырезает точку из зоны.
      if (p.isPositive === false) inside = false;
      else inside = true;
    }
    for (let i = 0; i < pts.length; i += 2) {
      const j = (i + 2) % pts.length;
      best = Math.min(best, distToSegment(x, y, pts[i], pts[i + 1], pts[j], pts[j + 1]));
    }
  }
  return inside ? 0 : best;
}

/** Как близко к зоне прошёл путь из точек {x, y}, px; step — шаг проверки вдоль пути. */
export function pathDistance(points, polys, step = 50) {
  let best = Infinity;
  points.forEach((b, i) => {
    const a = points[i - 1] ?? b;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let j = i ? 1 : 0; j <= n && best; j++) {
      best = Math.min(best, distToPolygons(a.x + ((b.x - a.x) * j) / n, a.y + ((b.y - a.y) * j) / n, polys));
    }
  });
  return best;
}

/** Полоса вдоль отрезка стены: четырёхугольник, half — половина ширины, px. */
export function stripAround([ax, ay, bx, by], half) {
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const nx = (-(by - ay) / len) * half, ny = ((bx - ax) / len) * half;
  return [ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny];
}

/** Пиксели в единицы сцены (футы и т. п.). */
export function pxToUnits(px, gridSize, gridDistance) {
  if (!gridSize) return px;
  return (px / gridSize) * gridDistance;
}

/** Дотягивается ли персонаж: range 0 — без ограничения. */
export function inRange(sys, distUnits) {
  const s = normalizeSystem(sys);
  if (!s.range) return true;
  return distUnits <= s.range + 1e-6;
}

/**
 * Куда ставить плашку на экране. Якорь — верхняя середина зоны;
 * если сверху не помещается, плашка уходит под зону.
 * @returns {{left: number, top: number, below: boolean}}
 */
export function placePlaque({ anchorTop, anchorBottom, viewW, viewH, w, h, gap = 14, margin = 8 }) {
  let below = false;
  let top = anchorTop.y - gap - h;
  if (top < margin) {
    below = true;
    top = anchorBottom.y + gap;
  }
  top = Math.max(margin, Math.min(viewH - h - margin, top));
  const left = Math.max(margin, Math.min(viewW - w - margin, anchorTop.x - w / 2));
  return { left, top, below };
}

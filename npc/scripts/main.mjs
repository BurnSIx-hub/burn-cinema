/**
 * NPC Cards — Foundry VTT Module
 * Коллекционные карточки NPC для игроков
 *
 * У ГМа — «Картотека» (папки, поиск, кто чем владеет, выдать и забрать)
 * и «Мастерская» (правка карточки). У игрока — его коллекция.
 */

import {
  loadBase, isLoaded, baseCards, baseFolders, mutateBase,
  publishedFrom, prunePlayerCards, cardsInFolder, backupBase, randomHex,
} from "./store.mjs";
import { showReveal, showInspect } from "./fx.mjs";
import { mayLeave } from "../../scripts/ask-close.mjs";
import { askSure } from "../../scripts/ask-sure.mjs";

const MODULE_ID = "npc-cards";
const SOCKET_EVENT = "module.burn-cinema"; // единый канал контейнера

const esc = s => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");

// Локализация: строки в lang/ru.json и lang/en.json (ключи NPCCARDS.*)
const L  = (k)    => game.i18n.localize(`NPCCARDS.${k}`);
const LF = (k, d) => game.i18n.format(`NPCCARDS.${k}`, d);

// ── Card templates ────────────────────────────────────────────────────────────

// label встроенных шаблонов локализуется в getTemplates() (при загрузке модуля i18n ещё не готов)
const DEFAULT_TEMPLATES = {
  // Пять старых рамок — тоже объёмные (рендеры по нарисованным картинкам);
  // у серебряной свой набор слоёв: имя «silver» занято чеканной
  arcane:    { id: "arcane",    file: "assets/cards/relief/base-arcane.webp", builtin: true, relief: "arcane" },
  adventure: { id: "adventure", file: "assets/cards/relief/base-adventure.webp", builtin: true, relief: "adventure" },
  silver:    { id: "silver",    file: "assets/cards/relief/base-argent.webp", builtin: true, relief: "argent" },
  divine:    { id: "divine",    file: "assets/cards/relief/base-divine.webp", builtin: true, relief: "divine" },
  map:       { id: "map",       file: "assets/cards/relief/base-map.webp", builtin: true, relief: "map" },
  reliefGold:   { id: "reliefGold",   file: "assets/cards/relief/base-gold.webp",   builtin: true, relief: "gold" },
  reliefSilver: { id: "reliefSilver", file: "assets/cards/relief/base-silver.webp", builtin: true, relief: "silver" },
  reliefBronze: { id: "reliefBronze", file: "assets/cards/relief/base-bronze.webp", builtin: true, relief: "bronze" },
  reliefDark:   { id: "reliefDark",   file: "assets/cards/relief/base-dark.webp",   builtin: true, relief: "dark" },
};

/** Шаблон новой карточки. */
const NEW_CARD_TEMPLATE = "reliefGold";

/** Светлые рамки: подпись на них тёмная («Как у рамки»). */
const DARK_INK_TEMPLATES = new Set(["silver", "divine", "map"]);

/** Где подпись у объёмной карточки: под окном арта или внизу окна. */
const TEXT_PLACES = ["under", "window"];
const textPlace = (card) => TEXT_PLACES.includes(card.textPlace) ? card.textPlace : "under";

// Список своих рамок нужен каждой карточке при каждой отрисовке — разбираем
// его только после изменения
let _customRaw = null, _custom = [];
function getCustomTemplates() {
  const raw = getSetting("customTemplates") || "[]";
  if (raw !== _customRaw) {
    _customRaw = raw;
    try { _custom = JSON.parse(raw); } catch { _custom = []; }
  }
  return _custom;
}

async function saveCustomTemplates(templates) {
  await setSetting("customTemplates", JSON.stringify(templates));
}

function getTemplates() {
  const result = {};
  for (const t of Object.values(DEFAULT_TEMPLATES)) result[t.id] = { ...t, label: L(`Templates.${t.id}`) };
  for (const t of getCustomTemplates()) result[t.id] = t;
  return result;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function modPath(file) {
  return `modules/burn-cinema/npc/${file}`;
}

/**
 * Источник картинки шаблона.
 * - dataUrl — старые кастомные шаблоны, сохранённые как base64 (обратная совместимость)
 * - builtin — файлы внутри модуля
 * - иначе — путь, загруженный через FilePicker.upload (worlds/<мир>/npc-cards/...)
 */
function tmplSrc(t) {
  if (t.dataUrl) return t.dataUrl;
  if (t.builtin) return modPath(t.file);
  return t.file;
}

const getFilePicker = () => foundry.applications.apps.FilePicker.implementation;

/**
 * Загружает картинку в папку мира и возвращает путь.
 * Хранить картинки как base64 в настройках мира нельзя — они реплицируются
 * на всех клиентов при каждом изменении и раздувают БД мира.
 */
async function uploadImage(file) {
  const dir = `worlds/${game.world.id}/npc-cards`;
  const fp = getFilePicker();
  try { await fp.createDirectory("data", dir); }
  catch (e) { /* EEXIST — папка уже есть */ }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const renamed = new File([file], `${Date.now()}-${safeName}`, { type: file.type });
  const res = await fp.upload("data", dir, renamed, {}, { notify: false });
  if (!res?.path) throw new Error(L("Err.noPath"));
  return res.path;
}

function getSetting(key) {
  return game.settings.get(MODULE_ID, key);
}

function setSetting(key, value) {
  return game.settings.set(MODULE_ID, key, value);
}

/**
 * Один раз: арт, который старая версия хранила прямо в карточках и рамках
 * (base64), переложить в файлы мира. Иначе мегабайты картинок лежат в общей
 * настройке: их качает каждый клиент при входе и заново при каждой правке.
 * Не загрузилась — остаётся как была. Прежняя база сохраняется рядом копией.
 */
async function moveArtToFiles() {
  const isData = (v) => /^data:image\//i.test(v ?? "");
  const toFile = async (url) => {
    const blob = await (await fetch(url)).blob();
    const ext = blob.type.split("/")[1].replace("svg+xml", "svg");
    return uploadImage(new File([blob], randomHex(8) + "." + ext, { type: blob.type }));
  };
  const move = async (list, field) => {
    const paths = new Map();
    for (const x of list) {
      if (!isData(x[field])) continue;
      try { paths.set(x.id, await toFile(x[field])); }
      catch (err) { console.error("[NPC Cards] картинка не перенесена в файл", x.id, err); }
    }
    return paths;
  };
  if (baseCards().some(c => isData(c.image))) {
    await backupBase();
    const paths = await move(baseCards(), "image");
    if (paths.size) await mutateBase(getPublishedCards, cards => {
      for (const c of cards) if (paths.has(c.id) && isData(c.image)) c.image = paths.get(c.id);
    }, notifyGMs);
  }
  const frames = await move(getCustomTemplates(), "dataUrl");
  if (frames.size) await saveCustomTemplates(getCustomTemplates().map(t => {
    if (!frames.has(t.id)) return t;
    const { dataUrl, ...rest } = t;
    return { ...rest, file: frames.get(t.id), builtin: false };
  }));
}

const randomId = (prefix) => prefix + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);

/**
 * Выданные карточки — общая настройка мира, её получает каждый клиент.
 * Полная база (с невыданными) — только у ГМа, в файле (см. store.mjs).
 */
function getPublishedCards() {
  try { return JSON.parse(getSetting("allCards") || "[]"); }
  catch { return []; }
}

function getAllPlayerCards() {
  try {
    const data = JSON.parse(getSetting("playerCards") || "{}");
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

/** У ГМа — вся база, у игрока — только выданные. */
function getAllCards() {
  return game.user.isGM && isLoaded() ? baseCards() : getPublishedCards();
}

const otherGMs = () => game.users.filter(u => u.isGM && u.active && u.id !== game.user.id).map(u => u.id);
const notifyGMs = () => {
  const ids = otherGMs();
  if (ids.length) game.socket.emit(SOCKET_EVENT, { type: "npc.storeChanged" }, { recipients: ids });
};

// Коллекции лежат одной настройкой: две правки разом — и вторая запишет её
// без первой. Поэтому всё, что их меняет, идёт по одному.
let _queue = Promise.resolve();
function serial(fn) {
  const p = _queue.then(fn);
  _queue = p.catch(() => {});
  return p;
}

/** Изменить базу ГМа и привести общую настройку в соответствие. */
const changeBase = (fn) => serial(async () => {
  const result = await mutateBase(getPublishedCards, fn, notifyGMs);
  await syncPublished();
  return result;
});

/** Папки и раскладка по ним видны только ГМу — общую настройку не трогаем. */
function changeFolders(fn) {
  return mutateBase(getPublishedCards, fn, notifyGMs);
}

/**
 * В общей настройке — ровно те карточки, что есть у игроков (данные из базы).
 * Заодно из коллекций уходят удалённые карточки и удалённые игроки.
 * Звать сразу после loadBase или mutateBase: они только что прочли файл.
 */
async function syncPublished() {
  if (!game.user.isGM || !isLoaded()) return;
  const base = baseCards();
  const pruned = prunePlayerCards(getAllPlayerCards(), base.map(c => c.id), game.users.map(u => u.id));
  if (pruned) await setSetting("playerCards", JSON.stringify(pruned));
  const published = getPublishedCards();
  const next = publishedFrom(base, getAllPlayerCards());
  if (JSON.stringify(next) !== JSON.stringify(published)) await setSetting("allCards", JSON.stringify(next));
}

async function ensureBase() {
  if (!game.user.isGM) return true;
  try { await loadBase(getPublishedCards); return true; }
  catch (err) {
    console.error("[NPC Cards] база карточек", err);
    ui.notifications.error(LF("BaseLoadFailed", { error: err.message }));
    return false;
  }
}

/** Cards owned by a specific user */
function getPlayerCards(userId) {
  const ids = getAllPlayerCards()[userId];
  return Array.isArray(ids) ? ids : [];
}

/**
 * Выдать карточку игрокам или забрать у них. Дата выдачи пишется в базу ГМа
 * (её видит только ГМ), порядок в коллекции — порядок получения.
 * give = null — наоборот к тому, что есть у первого игрока.
 * Возвращает { give, changed: [id игроков, у кого что-то поменялось] }.
 */
const setHolders = (cardId, userIds, give = null) => serial(async () => {
  const data = getAllPlayerCards();
  const has = (uid) => Array.isArray(data[uid]) && data[uid].includes(cardId);
  give ??= !has(userIds[0]);
  const changed = userIds.filter(uid => has(uid) !== give);
  if (!changed.length) return { give, changed };
  for (const uid of changed) {
    const ids = give ? [...(Array.isArray(data[uid]) ? data[uid] : []), cardId] : data[uid].filter(id => id !== cardId);
    if (ids.length) data[uid] = ids; else delete data[uid];
  }
  await setSetting("playerCards", JSON.stringify(data));
  await mutateBase(getPublishedCards, cards => {
    const c = cards.find(x => x.id === cardId);
    if (!c) return;
    const at = { ...(c.givenAt ?? {}) };
    for (const uid of userIds) {
      if (give) at[uid] ??= Date.now();
      else delete at[uid];
    }
    c.givenAt = at;
  }, notifyGMs);
  await syncPublished();
  return { give, changed };
});

const playersOf = () => game.users.filter(u => !u.isGM);
const userColor = (u) => u.color?.css ?? String(u.color ?? "#888");
const charName = (u) => u.character?.name || u.name;

/** Картинка токена персонажа игрока (для значков на карточках). */
function userToken(u) {
  const t = u.character?.prototypeToken;
  const tex = t?.texture?.src;
  return (tex && !tex.includes("*") ? tex : null) || t?.ring?.subject?.texture || u.character?.img || u.avatar || null;
}

/** Subject персонажа игрока (для плиток «у кого есть»). */
function userSubject(u) {
  const t = u.character?.prototypeToken;
  const tex = t?.texture?.src;
  return t?.ring?.subject?.texture || u.character?.img || (tex && !tex.includes("*") ? tex : null) || u.avatar || null;
}

/**
 * Обрезка прозрачных полей: у токенов и subject фигура занимает малую часть
 * холста, и в маленьком значке её не разглядеть. "head" — квадрат вокруг
 * головы (верхняя половина фигуры по центру масс её верхней части): для
 * значков-кружков. Результат кешируется.
 */
const _thumbs = new Map();
const _thumbsDone = new Map();
function trimmedThumb(src, mode = "full", size = 240) {
  if (!src) return Promise.resolve(null);
  const key = mode + "|" + src;
  if (!_thumbs.has(key)) _thumbs.set(key, new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const k = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * k));
        const h = Math.max(1, Math.round(img.naturalHeight * k));
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          if (d[(y * w + x) * 4 + 3] > 24) {
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
        if (x1 < 0) return resolve(src);
        let sx = x0, sy = y0, bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        if (mode === "head") {
          const side = Math.max(1, Math.min(bw, Math.round(bh * 0.5)));
          let sum = 0, n = 0;
          for (let y = y0; y < y0 + side; y++) for (let x = x0; x <= x1; x++) {
            if (d[(y * w + x) * 4 + 3] > 24) { sum += x; n++; }
          }
          const cx = n ? sum / n : (x0 + x1) / 2;
          sx = Math.round(Math.max(x0, Math.min(cx - side / 2, x1 + 1 - side)));
          bw = bh = side;
        }
        const kk = Math.min(1, size / Math.max(bw, bh));
        const o = document.createElement("canvas");
        o.width = Math.max(1, Math.round(bw * kk));
        o.height = Math.max(1, Math.round(bh * kk));
        o.getContext("2d").drawImage(c, sx, sy, bw, bh, 0, 0, o.width, o.height);
        resolve(o.toDataURL("image/webp"));
      } catch { resolve(src); } // чужой сервер без CORS — показываем как есть
    };
    img.onerror = () => resolve(null);
    img.src = src;
  }).then(url => { _thumbsDone.set(key, url); return url; }));
  return _thumbs.get(key);
}

/** <img> фигуры игрока: обрезанная копия подставится, как будет готова. */
function figImg(src, title = "", style = "", mode = "full") {
  const done = src ? _thumbsDone.get(mode + "|" + src) : null;
  return '<img class="npc-fig" alt="" data-fig="' + esc(src ?? "") + '" data-mode="' + mode + '"' + (done ? ' src="' + esc(done) + '"' : "")
    + (title ? ' title="' + esc(title) + '"' : "") + (style ? ' style="' + esc(style) + '"' : "") + ">";
}

function hydrateFigures(root) {
  root.querySelectorAll("img.npc-fig[data-fig]").forEach(img => {
    if (img.getAttribute("src")) return;
    const src = img.dataset.fig;
    if (!src) { img.classList.add("none"); return; }
    trimmedThumb(src, img.dataset.mode || "full").then(url => { if (url) img.src = url; else img.classList.add("none"); });
  });
}

const fmtDate = (ts) => new Date(ts).toLocaleDateString(game.i18n.lang, { day: "numeric", month: "short" });

// ── Card HTML builder ─────────────────────────────────────────────────────────

function buildCardHTML(card) {
  const templates = getTemplates();
  const tmpl = templates[card.template] || templates.arcane || Object.values(templates)[0];
  if (tmpl.relief) return buildReliefHTML(card, tmpl);
  const frameSrc = tmplSrc(tmpl);
  const tone = (card.textTone === "light" || card.textTone === "dark")
    ? card.textTone
    : (DARK_INK_TEMPLATES.has(tmpl.id) ? "dark" : "light");

  const textStyle = (card.textOffsetX || card.textOffsetY)
    ? 'style="left:calc(var(--npc-text-left,10%) + ' + (card.textOffsetX||0) + 'px);top:calc(var(--npc-text-top,77%) + ' + (card.textOffsetY||0) + 'px);"'
    : "";

  // Та же раскладка, что в Мастерской: сдвиг и масштаб от середины верха
  const artInner = artImg(card);

  const nameSizeStyle = card.nameFontSize ? ' style="font-size:' + card.nameFontSize + 'px;"' : "";
  const descSizeStyle = card.descFontSize ? ' style="font-size:' + card.descFontSize + 'px;"' : "";

  const descHTML = card.desc
    ? '<div class="npc-card-desc"' + descSizeStyle + '>' + esc(card.desc) + '</div>'
    : "";

  return '<div class="npc-card" data-card-id="' + esc(card.id) + '" data-template="' + esc(card.template) + '" data-tone="' + tone + '">'
    + '<img class="npc-card-frame" src="' + esc(frameSrc) + '" alt="" draggable="false">'
    + '<div class="npc-card-art">' + artInner + '</div>'
    + '<div class="npc-card-text" ' + textStyle + '>'
    + '<div class="npc-card-name"' + nameSizeStyle + '>' + esc(card.name) + '</div>'
    + descHTML
    + '</div>'
    + '</div>';
}

/**
 * Объёмная карточка (рамки из Blender). Слои стоят на разной глубине:
 * кромка сзади, фон окна, арт, рамка (пять рендеров с разным светом —
 * при наклоне они сменяют друг друга), подпись, блик. Арт лежит в слое
 * «выхода»: всё, что выше начала арки окна, рисуется поверх рамки.
 * Окно арта того же размера, что у плоских рамок, — сдвиги и масштаб арта совпадают.
 */
function buildReliefHTML(card, tmpl) {
  const m = tmpl.relief;
  const R = (f) => modPath("assets/cards/relief/" + f);
  const artInner = artImg(card);
  const textStyle = (card.textOffsetX || card.textOffsetY)
    ? 'style="left:calc(var(--npc-text-left,10%) + ' + (card.textOffsetX||0) + 'px);top:calc(var(--npc-text-top,77%) + ' + (card.textOffsetY||0) + 'px);"'
    : "";
  const nameSizeStyle = card.nameFontSize ? ' style="font-size:' + card.nameFontSize + 'px;"' : "";
  const descSizeStyle = card.descFontSize ? ' style="font-size:' + card.descFontSize + 'px;"' : "";
  const descHTML = card.desc ? '<div class="npc-card-desc"' + descSizeStyle + '>' + esc(card.desc) + '</div>' : "";
  const light = ["c", "l", "r", "u", "d"].map(k => '<img class="npc-rl-l' + k + '" src="' + R("frame-" + m + "-" + k + ".webp") + '" alt="" draggable="false">').join("");
  // Под окном на светлой рамке — тёмные чернила; в окне — всегда светлые по тёмному
  const place = textPlace(card);
  const tone = place === "under" && DARK_INK_TEMPLATES.has(tmpl.id) ? "dark" : "light";
  return '<div class="npc-card npc-relief" data-card-id="' + esc(card.id) + '" data-template="' + esc(card.template) + '" data-tone="' + tone + '" data-place="' + place + '" data-metal="' + m + '"' + (card.foil ? ' data-foil="1"' : "")
    + '>'
    + '<div class="npc-rl-tilt">'
    + '<div class="npc-rl-edge" style="--z:-1px"></div><div class="npc-rl-edge" style="--z:-2px"></div><div class="npc-rl-edge" style="--z:-3px"></div>'
    + '<img class="npc-rl-base" src="' + R("base-" + m + ".webp") + '" alt="" draggable="false">'
    + '<div class="npc-rl-frame">' + light + '<div class="npc-rl-foil"></div></div>'
    + '<div class="npc-rl-fig"><div class="npc-card-art">' + artInner + '</div></div>'
    + '<div class="npc-rl-fade"></div>'
    + '<div class="npc-card-text" ' + textStyle + '>'
    + '<div class="npc-card-name"' + nameSizeStyle + '>' + esc(card.name) + '</div>'
    + descHTML
    + '</div>'
    + '<div class="npc-rl-glare"></div>'
    + '</div></div>';
}

/** Наклон объёмных карточек за мышью — один слушатель на окно. */
let _tiltCard = null, _tiltFrame = 0, _tiltX = 0, _tiltY = 0;
function setTilt(el, nx, ny) {
  const s = el.style;
  s.setProperty("--ry", (nx * 14).toFixed(2) + "deg");
  s.setProperty("--rx", (-ny * 14).toFixed(2) + "deg");
  s.setProperty("--wl", Math.max(0, -nx * 1.3).toFixed(3));
  s.setProperty("--wr", Math.max(0, nx * 1.3).toFixed(3));
  s.setProperty("--wu", Math.max(0, -ny * 1.3).toFixed(3));
  s.setProperty("--wd", Math.max(0, ny * 1.3).toFixed(3));
  s.setProperty("--gx", (50 + nx * 45).toFixed(1) + "%");
  s.setProperty("--gy", (45 + ny * 45).toFixed(1) + "%");
}
function onTiltMove(e) {
  const el = e.target?.closest?.(".npc-relief");
  // В Мастерской карточку двигают мышью — там она стоит ровно
  const card = el && !el.closest(".npc-stage") ? el : null;
  if (_tiltCard && _tiltCard !== card) resetTilt();
  if (!card) return;
  _tiltCard = card;
  _tiltX = e.clientX; _tiltY = e.clientY;
  if (_tiltFrame) return;
  // rAF окна, в котором карточка: вынесенное окно живёт своей жизнью
  _tiltFrame = card.ownerDocument.defaultView.requestAnimationFrame(() => {
    _tiltFrame = 0;
    if (!_tiltCard?.isConnected) { _tiltCard = null; return; }
    const r = _tiltCard.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, (_tiltX - r.left) / r.width * 2 - 1));
    const ny = Math.max(-1, Math.min(1, (_tiltY - r.top) / r.height * 2 - 1));
    setTilt(_tiltCard, nx, ny);
  });
}
function resetTilt() {
  if (_tiltCard) setTilt(_tiltCard, 0, 0);
  _tiltCard = null;
}

/** Карточка в рамке нужного размера: сама она всегда 300×384, размер — масштабом. */
function cardBox(card, scale) {
  const style = scale ? ' style="--s:' + scale + '"' : "";
  return '<div class="npc-box"' + style + '><div class="npc-box-in">' + buildCardHTML(card) + '</div></div>';
}

/** Соотношение сторон артов по адресу картинки: узнаётся, когда картинка загрузилась. */
const ART_AR = new Map();
/** Ключ адреса: арт бывает встроенным data:-адресом в мегабайты — его не копируем целиком. */
const arKey = (src) => (src?.length > 512 ? src.length + ":" + src.slice(0, 64) + src.slice(-256) : src);

/** Стиль картинки арта — один для Мастерской, коллекции и показа. */
function artImgStyle(card) {
  const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const scale = n(card.imgScale, 100) / 100 || 1;
  const ar = ART_AR.get(arKey(card.image));
  return "left:" + n(card.imgOffsetX) + "px;top:" + n(card.imgOffsetY) + "px;transform:scale(" + scale + ");" + (ar ? "--ar:" + ar + ";" : "");
}

/** Картинка арта; с известным соотношением сторон она сразу целиком (см. .npc-card-art img[data-ar]). */
function artImg(card) {
  if (!card.image) return "";
  return '<img src="' + esc(card.image) + '" alt="' + esc(card.name) + '" loading="lazy" draggable="false"'
    + (ART_AR.has(arKey(card.image)) ? " data-ar" : "") + ' style="' + artImgStyle(card) + '">';
}

/**
 * Арт загрузился — рамка картинки становится размером со всю картинку, а не с окно.
 * Раньше картинка обрезалась по окну (cover), и масштаб со сдвигом двигали уже
 * обрезанное: срезанную голову было не вернуть. В окне на 100% вид прежний,
 * у объёмных рамок над окном теперь видно то, что раньше срезалось.
 * Слушают окно карточек, показ и осмотр (load не всплывает — ловим на погружении).
 */
function onArtLoad(e) {
  const img = e.target;
  if (!img?.matches?.(".npc-card-art img") || !img.naturalWidth || !img.naturalHeight) return;
  const ar = Math.round(img.naturalWidth / img.naturalHeight * 1e5) / 1e5;
  ART_AR.set(arKey(img.getAttribute("src")), ar);
  img.style.setProperty("--ar", String(ar));
  img.setAttribute("data-ar", "");
}

// ── Показ и осмотр (scripts/fx.mjs) ───────────────────────────────────────────

/** Что нужно показу и осмотру: лицо карточки, рубашка и оборот её металла. */
function fxOpts(card) {
  const templates = getTemplates();
  const tmpl = templates[card.template] || templates.arcane || Object.values(templates)[0];
  const metal = tmpl?.relief || "gold";
  return {
    html: buildCardHTML(card),
    fit: onArtLoad,
    metal,
    back: modPath("assets/cards/relief/back-" + metal + ".webp"),
    info: modPath("assets/cards/relief/info-" + metal + ".webp"),
    labels: { revealHint: L("RevealHint"), inspectHint: L("InspectHint"), loreEmpty: L("LoreEmpty") },
  };
}

/** Игрок получил карточку. */
function showCardReveal(card) {
  showReveal(card, fxOpts(card));
}

/** Игрок рассматривает карточку из коллекции; info — сразу оборотом с текстом ГМа. */
function inspectCard(card, info, doc) {
  showInspect(card, info, { ...fxOpts(card), doc });
}

// ── Окно ─────────────────────────────────────────────────────────────────────

/** Масштаб карточки в Мастерской. */
const STAGE_SCALE = 1.2;
/** Масштаб карточки в сетке картотеки. */
const DECK_SCALE = 0.5;

/** Предел текста «об этом персонаже» на обороте. */
const LORE_MAX = 2000;

const DRAFT_DEFAULTS = {
  name: "", desc: "", lore: "", template: NEW_CARD_TEMPLATE, image: "", folder: "", textTone: "auto", foil: false, textPlace: "under",
  textOffsetX: 0, textOffsetY: 0, imgOffsetX: 0, imgOffsetY: 0, imgScale: 100,
  nameFontSize: 14, descFontSize: 10,
};

class NPCCardsApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "npc-cards-app",
    window: { title: "NPCCARDS.Title", resizable: true },
    position: { width: 1140, height: 780 },
    classes: ["npc-cards"],
  };

  constructor(options = {}) {
    const gm = game.user.isGM;
    super(foundry.utils.mergeObject({
      window: { title: gm ? "NPCCARDS.TitleGM" : "NPCCARDS.TitlePlayer" },
      position: gm ? { width: 1140, height: 780 } : { width: 960, height: 740 },
    }, options));
  }

  _view = "deck";        // ГМ: "deck" — картотека, "edit" — Мастерская
  _folder = "all";       // "all", "none" или id папки
  _filter = "all";       // "all", "given", "hidden"
  _search = "";
  _selectedCardId = null;
  _draft = null;         // карточка в Мастерской (несохранённая правка)
  _dragId = null;
  _clean = "";           // черновик в том виде, в каком его открыли
  _saving = false;
  _pending = new Set();  // плитки игроков, по которым выдача ещё идёт

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.element.addEventListener("pointermove", onTiltMove, { passive: true });
    this.element.addEventListener("pointerleave", resetTilt);
    this.element.addEventListener("load", onArtLoad, true);
  }

  async _renderHTML() {
    const div = document.createElement("div");
    div.className = "npc-root";
    div.innerHTML = await this._buildHTML();
    return div;
  }

  _replaceHTML(result, content) {
    // Сохранить прокрутку списков: выбор карточки перерисовывает окно
    const scroll = {};
    content.querySelectorAll("[data-scroll]").forEach(s => { scroll[s.dataset.scroll] = s.scrollTop; });
    // и место ввода в поиске: окно перерисовывается и само, пока в нём печатают
    const typing = content.ownerDocument.activeElement;
    const caret = typing?.id === "npc-search" && content.contains(typing) ? [typing.selectionStart, typing.selectionEnd] : null;
    content.replaceChildren(result);
    if (caret) {
      const search = content.querySelector("#npc-search");
      search?.focus();
      search?.setSelectionRange(...caret);
    }
    content.querySelectorAll("[data-scroll]").forEach(s => {
      if (scroll[s.dataset.scroll] != null) s.scrollTop = scroll[s.dataset.scroll];
    });
    hydrateFigures(content);
    this._activateListeners(content);
  }

  async _buildHTML() {
    if (!game.user.isGM) return this._buildPlayer();
    await ensureBase();
    return this._view === "edit" ? this._buildWorkshop() : this._buildDeck();
  }

  async close(options = {}) {
    if (this.rendered && !(await this._leaveDraft(options))) return this;
    return super.close(options);
  }

  _onClose(options) {
    super._onClose(options);
    // Игрок: всё, что было в коллекции при закрытии, больше не «новое»
    if (!game.user.isGM) markSeen(getPlayerCards(game.user.id));
  }

  // ── Шапка ГМа ──

  _segment(count) {
    const on = v => this._view === v ? " on" : "";
    return '<div class="npc-seg">'
      + '<button type="button" data-view="deck" class="' + on("deck") + '">' + L("Deck") + ' · ' + count + '</button>'
      + '<button type="button" data-view="edit" class="' + on("edit") + '">' + L("Workshop") + '</button>'
      + '</div>';
  }

  // ── Картотека ──

  _buildDeck() {
    const cards = getAllCards();
    const folders = baseFolders().sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
    if (!["all", "none"].includes(this._folder) && !folders.some(f => f.id === this._folder)) this._folder = "all";
    if (this._selectedCardId && !cards.some(c => c.id === this._selectedCardId)) this._selectedCardId = null;

    const players = playersOf();
    const pc = getAllPlayerCards();
    const holders = id => players.filter(u => Array.isArray(pc[u.id]) && pc[u.id].includes(id));

    const inFolder = cardsInFolder(cards, folders, this._folder);
    const givenCount = inFolder.filter(c => holders(c.id).length).length;
    const shown = inFolder.filter(c => this._filter === "all"
      || (this._filter === "given") === (holders(c.id).length > 0));
    const sort = getSetting("uiGmSort");
    const byName = (a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), game.i18n.lang);
    shown.sort(sort === "new" ? (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || byName(a, b) : byName);

    // Шапка
    const top = '<div class="npc-bar">'
      + this._segment(cards.length)
      + '<label class="npc-search"><i class="fas fa-magnifying-glass"></i>'
      + '<input type="text" id="npc-search" placeholder="' + esc(L("SearchGM")) + '" value="' + esc(this._search) + '"></label>'
      + '<button type="button" class="npc-btn gold" id="npc-new-card">' + L("NewCard") + '</button>'
      + '</div>';

    const pill = (f, label, n) => '<button type="button" class="npc-pill' + (this._filter === f ? " on" : "") + '" data-filter="' + f + '">'
      + label + ' <i>' + n + '</i></button>';
    const bar2 = '<div class="npc-bar npc-bar2">'
      + pill("all", L("FilterAll"), inFolder.length)
      + pill("given", L("FilterGiven"), givenCount)
      + pill("hidden", L("FilterHidden"), inFolder.length - givenCount)
      + '<button type="button" class="npc-pill npc-push" id="npc-sort">' + (sort === "new" ? L("SortNew") : L("SortName")) + '</button>'
      + '</div>';

    // Папки
    const collapsed = getSetting("uiFoldersCollapsed");
    const fd = (id, icon, name, n, extra = "") => '<div class="npc-fd' + (this._folder === id ? " on" : "") + extra + '" data-folder="' + esc(id) + '"'
      + (id !== "all" ? ' data-drop="' + esc(id) + '"' : "")
      + '><span class="npc-fd-ic">' + icon + '</span><span class="npc-fd-name">' + esc(name) + '</span><b>' + n + '</b></div>';
    const folderCount = id => cardsInFolder(cards, folders, id).length;
    const curName = this._folder === "all" ? L("AllFolder")
      : this._folder === "none" ? L("NoFolder")
      : folders.find(f => f.id === this._folder)?.name ?? "";
    const foldersCol = collapsed
      ? '<div class="npc-rail">'
        + '<button type="button" class="npc-fold" id="npc-folders-show" title="' + esc(L("ShowFolders")) + '">»</button>'
        + '<i class="fas fa-folder-open npc-rail-ic"></i>'
        + '<span class="npc-rail-cur">' + esc(curName) + ' · ' + inFolder.length + '</span>'
        + '</div>'
      : '<div class="npc-folders">'
        + '<div class="npc-fdhead"><span class="npc-cap">' + L("Folders") + '</span>'
        + '<button type="button" class="npc-fold" id="npc-folders-hide" title="' + esc(L("HideFolders")) + '">«</button></div>'
        + '<div class="npc-fdlist" data-scroll="folders">'
        + fd("all", '<i class="fas fa-layer-group"></i>', L("AllFolder"), cards.length)
        + folders.map(f => fd(f.id, '<i class="fas fa-folder' + (this._folder === f.id ? "-open" : "") + '"></i>', f.name, folderCount(f.id), " npc-fd-real")).join("")
        + fd("none", "", L("NoFolder"), folderCount("none"), " dim")
        + '<button type="button" class="npc-fd-add" id="npc-folder-add">' + L("NewFolder") + '</button>'
        + '</div>'
        + '<div class="npc-fdnote">' + L("FoldersHint") + '</div>'
        + '</div>';

    // Сетка
    const cell = c => {
      const hs = holders(c.id);
      const badge = hs.length
        ? '<div class="npc-who">' + hs.slice(0, 4).map(u => figImg(userToken(u), charName(u), "border-color:" + userColor(u), "head")).join("")
          + (hs.length > 4 ? '<span class="npc-more">+' + (hs.length - 4) + '</span>' : "") + '</div>'
        : '<div class="npc-hid">' + L("NotGiven") + '</div>';
      return '<div class="npc-cell' + (c.id === this._selectedCardId ? " sel" : "") + (hs.length ? "" : " dimmed") + '"'
        + ' data-card-id="' + esc(c.id) + '" draggable="true"'
        + ' data-search="' + esc((String(c.name ?? "") + " " + String(c.desc ?? "")).toLowerCase()) + '">'
        + cardBox(c, DECK_SCALE) + badge + '</div>';
    };
    const grid = '<div class="npc-grid-wrap" data-scroll="deck">'
      + (shown.length
        ? '<div class="npc-grid">' + shown.map(cell).join("") + '</div>'
        : '<div class="npc-empty">' + (cards.length ? L("NothingHere") : L("BaseEmpty")) + '</div>')
      + '<div class="npc-empty npc-nomatch" hidden>' + L("NoMatch") + '</div>'
      + '</div>';

    const selected = cards.find(c => c.id === this._selectedCardId) ?? null;

    return '<div class="npc-ui npc-gm">'
      + top + bar2
      + '<div class="npc-body">' + foldersCol + grid + this._buildSide(selected, folders, players, pc) + '</div>'
      + '<div class="npc-foot">' + L("FootHint") + '</div>'
      + '</div>';
  }

  _buildSide(card, folders, players, pc) {
    if (!card) return '<div class="npc-side"><div class="npc-side-empty">' + L("SideEmpty") + '</div></div>';
    const folder = folders.find(f => f.id === card.folder);
    const tiles = players.length
      ? players.map(u => {
          const has = Array.isArray(pc[u.id]) && pc[u.id].includes(card.id);
          const at = card.givenAt?.[u.id];
          const status = has ? (at ? LF("HasSince", { date: fmtDate(at) }) : L("Has")) : L("Give");
          return '<button type="button" class="npc-pl ' + (has ? "has" : "no") + (u.active ? "" : " off") + '"'
            + ' data-user-id="' + esc(u.id) + '" data-drop-user="' + esc(u.id) + '"'
            + ' title="' + esc(u.name + " — " + (has ? L("TakeTip") : L("GiveTip"))) + '">'
            + (has ? '<span class="npc-ck">✔</span>' : "")
            + '<span class="npc-plfig">' + figImg(userSubject(u)) + '</span>'
            + '<span class="npc-pln">' + esc(charName(u)) + '</span>'
            + '<small class="st">' + esc(status) + '</small>'
            + (has ? '<small class="st-hover">' + L("TakeBack") + '</small>' : "")
            + '</button>';
        }).join("")
      : '<div class="npc-side-empty">' + L("NoPlayers") + '</div>';

    return '<div class="npc-side" data-scroll="side">'
      + '<div class="npc-hero">' + cardBox(card, 0.5) + '</div>'
      + '<div class="npc-title">' + esc(card.name) + '</div>'
      + (card.desc ? '<div class="npc-sub">' + esc(card.desc) + '</div>' : "")
      + '<div class="npc-infold"><i class="fas fa-folder"></i> ' + esc(folder?.name ?? L("NoFolder")) + '</div>'
      + '<div class="npc-cap">' + L("PlayersCaption") + '</div>'
      + '<div class="npc-players">' + tiles + '</div>'
      + '<div class="npc-acts">'
      + '<button type="button" class="npc-btn" id="npc-give-all">' + L("GiveAll") + '</button>'
      + '<button type="button" class="npc-btn" id="npc-show-all" title="' + esc(L("ShowAllTip")) + '">' + L("ShowAll") + '</button>'
      + '<button type="button" class="npc-btn" id="npc-edit">' + L("EditBtn") + '</button>'
      + '<button type="button" class="npc-btn danger" id="npc-delete">' + L("DeleteBtn") + '</button>'
      + '</div>'
      + '</div>';
  }

  // ── Мастерская ──

  _buildWorkshop() {
    if (!this._draft) this._openDraft(newDraft(this._folder));
    const d = this._draft;
    const folders = baseFolders().sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
    const templates = getTemplates();
    if (!templates[d.template]) d.template = "arcane";

    const top = '<div class="npc-bar">'
      + this._segment(getAllCards().length)
      + '<span class="npc-editing">' + (d.id ? L("EditingLabel") + ' <b>' + esc(d.name || L("DefaultName")) + '</b>' : L("NewCardLabel")) + '</span>'
      + '<button type="button" class="npc-btn ghost npc-push" id="npc-back">' + L("BackToDeck") + '</button>'
      + '</div>';

    const tool = (key, label, value) => '<span class="npc-tool">' + label
      + '<button type="button" class="npc-rb" data-step="' + key + ':-1">−</button>'
      + '<b id="npc-v-' + key + '">' + value + '</b>'
      + '<button type="button" class="npc-rb" data-step="' + key + ':1">+</button></span>';

    const stage = '<div class="npc-stage">'
      + '<div class="npc-stage-card" id="npc-stage-card">' + cardBox(previewCard(d), STAGE_SCALE) + '</div>'
      + '<div class="npc-tools">'
      + tool("img", L("ToolArt"), d.imgScale + "%")
      + tool("name", L("ToolName"), d.nameFontSize + " px")
      + tool("desc", L("ToolDesc"), d.descFontSize + " px")
      + '<button type="button" class="npc-reset" id="npc-reset">' + L("Reset") + '</button>'
      + '</div>'
      + '<div class="npc-stage-hint">' + L("StageHint") + '</div>'
      + '</div>';

    const frames = Object.values(templates).map(t => '<button type="button" class="npc-frame' + (t.id === d.template ? " on" : "") + '"'
      + ' data-tmpl="' + esc(t.id) + '"' + (t.builtin ? "" : ' data-custom="1"')
      + ' title="' + esc(t.label + (t.builtin ? "" : " — " + L("FrameDeleteTip"))) + '">'
      + '<img src="' + esc(tmplSrc(t)) + '" alt="" draggable="false"></button>').join("")
      + '<label class="npc-frame add" title="' + esc(L("AddFrameTip")) + '">＋<span>' + L("AddFrame") + '</span>'
      + '<input type="file" id="npc-frame-file" accept="image/*" hidden></label>';

    const tone = (v, label) => '<button type="button" data-tone="' + v + '" class="' + (d.textTone === v ? "on" : "") + '">' + label + '</button>';

    const form = '<div class="npc-form" data-scroll="form">'
      + '<label class="npc-cap" for="npc-f-name">' + L("LabelName") + '</label>'
      + '<input type="text" id="npc-f-name" maxlength="40" placeholder="' + esc(L("PlaceholderName")) + '" value="' + esc(d.name) + '">'
      + '<label class="npc-cap" for="npc-f-desc">' + L("LabelDesc") + '</label>'
      + '<textarea id="npc-f-desc" maxlength="120" placeholder="' + esc(L("PlaceholderDesc")) + '">' + esc(d.desc) + '</textarea>'
      + '<div class="npc-cnt"><span id="npc-f-cnt">' + d.desc.length + '</span> / 120</div>'
      + '<label class="npc-cap" for="npc-f-lore">' + L("LabelLore") + '</label>'
      + '<textarea id="npc-f-lore" class="npc-lore" maxlength="' + LORE_MAX + '" placeholder="' + esc(L("PlaceholderLore")) + '">' + esc(d.lore ?? "") + '</textarea>'
      + '<div class="npc-cnt"><span id="npc-f-lcnt">' + String(d.lore ?? "").length + '</span> / ' + LORE_MAX + '</div>'
      + '<label class="npc-cap" for="npc-f-image">' + L("LabelArt") + '</label>'
      + '<div class="npc-row"><input type="text" id="npc-f-image" placeholder="' + esc(L("PlaceholderImage")) + '" value="' + esc(d.image) + '">'
      + '<button type="button" class="npc-btn" id="npc-f-browse" title="' + esc(L("ChooseArt")) + '"><i class="fas fa-folder-open"></i></button></div>'
      + '<label class="npc-cap" for="npc-f-folder">' + L("LabelFolder") + '</label>'
      + '<select id="npc-f-folder"><option value="">' + esc(L("NoFolder")) + '</option>'
      + folders.map(f => '<option value="' + esc(f.id) + '"' + (f.id === d.folder ? " selected" : "") + '>' + esc(f.name) + '</option>').join("")
      + '</select>'
      + '<span class="npc-cap">' + L("LabelFrame") + '</span>'
      + '<div class="npc-frames">' + frames + '</div>'
      + (templates[d.template]?.relief
        ? '<div class="npc-row"><span class="npc-cap npc-cap-inline">' + L("LabelFoil") + '</span>'
          + '<div class="npc-radio"><button type="button" data-foil="0" class="' + (d.foil ? "" : "on") + '">' + L("FoilOff") + '</button>'
          + '<button type="button" data-foil="1" class="' + (d.foil ? "on" : "") + '">' + L("FoilOn") + '</button></div></div>'
          + '<div class="npc-row"><span class="npc-cap npc-cap-inline">' + L("LabelPlace") + '</span>'
          + '<div class="npc-radio">' + TEXT_PLACES.map(v => '<button type="button" data-place="' + v + '" class="' + (textPlace(d) === v ? "on" : "") + '">' + L(v === "under" ? "PlaceUnder" : "PlaceWindow") + '</button>').join("") + '</div></div>'
        : '<div class="npc-row"><span class="npc-cap npc-cap-inline">' + L("LabelText") + '</span>'
          + '<div class="npc-radio">' + tone("auto", L("ToneAuto")) + tone("light", L("ToneLight")) + tone("dark", L("ToneDark")) + '</div></div>')
      + '<div class="npc-formfoot">'
      + '<button type="button" class="npc-btn ghost" id="npc-f-cancel">' + L("Cancel") + '</button>'
      + '<button type="button" class="npc-btn gold" id="npc-f-save">' + L("Save") + '</button>'
      + '</div>'
      + '</div>';

    return '<div class="npc-ui npc-gm">' + top + '<div class="npc-body npc-ws">' + stage + form + '</div></div>';
  }

  // ── Коллекция игрока ──

  _buildPlayer() {
    const ids = getPlayerCards(game.user.id);
    const byId = new Map(getPublishedCards().map(c => [c.id, c]));
    const order = ids.filter(id => byId.has(id));
    const seen = seenIds(order);
    const sort = getSetting("uiPlayerSort");
    const list = sort === "name"
      ? order.map(id => byId.get(id)).sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), game.i18n.lang))
      : [...order].reverse().map(id => byId.get(id));
    const scale = Number(getSetting("uiPlayerScale")) || 0.7;

    const top = '<div class="npc-bar">'
      + '<span class="npc-mine">' + LF("MyCount", { n: list.length }) + '</span>'
      + '<label class="npc-search"><i class="fas fa-magnifying-glass"></i>'
      + '<input type="text" id="npc-search" placeholder="' + esc(L("SearchPlayer")) + '" value="' + esc(this._search) + '"></label>'
      + '<button type="button" class="npc-pill" id="npc-psort">' + (sort === "name" ? L("SortName") : L("SortNew")) + '</button>'
      + '<label class="npc-size">' + L("Size")
      + '<input type="range" id="npc-size" min="0.4" max="1.2" step="0.05" value="' + scale + '"></label>'
      + '</div>';

    const body = list.length
      ? '<div class="npc-pgrid" id="npc-pgrid" style="--s:' + scale + '">'
        + list.map(c => '<div class="npc-pcell" data-card-id="' + esc(c.id) + '"'
          + ' data-search="' + esc((String(c.name ?? "") + " " + String(c.desc ?? "")).toLowerCase()) + '">'
          + (seen.has(c.id) ? "" : '<span class="npc-new">' + L("NewBadge") + '</span>')
          + cardBox(c) + '</div>').join("")
        + '</div>'
      : '<div class="npc-empty">✦ ' + L("NoCards") + ' ✦</div>';

    return '<div class="npc-ui npc-player">' + top
      + '<div class="npc-grid-wrap" data-scroll="player">' + body
      + '<div class="npc-empty npc-nomatch" hidden>' + L("NoMatch") + '</div></div>'
      + '</div>';
  }

  // ── Слушатели ──

  _activateListeners(el) {
    // Поиск — без перерисовки, чтобы не терять фокус
    const search = el.querySelector("#npc-search");
    const applySearch = () => {
      const q = this._search.trim().toLowerCase();
      let any = false, total = 0;
      el.querySelectorAll("[data-search]").forEach(c => {
        total++;
        const ok = !q || c.dataset.search.includes(q);
        c.hidden = !ok;
        if (ok) any = true;
      });
      const nm = el.querySelector(".npc-nomatch");
      if (nm) nm.hidden = any || !total;
    };
    search?.addEventListener("input", () => { this._search = search.value; applySearch(); });
    applySearch();

    if (!game.user.isGM) return this._activatePlayer(el);

    el.querySelectorAll(".npc-seg [data-view]").forEach(b => b.addEventListener("click", () => {
      if (b.dataset.view === this._view) return;
      this._view = b.dataset.view;
      this.render();
    }));

    if (this._view === "edit") this._activateWorkshop(el);
    else this._activateDeck(el);
  }

  _activatePlayer(el) {
    // Левая кнопка — рассмотреть, правая — сразу оборотом с текстом ГМа
    const open = (card, info) => {
      const found = getPublishedCards().find(c => c.id === card.dataset.cardId);
      if (found) inspectCard(found, info, card.ownerDocument);
    };
    el.querySelectorAll(".npc-pcell .npc-card").forEach(card => {
      card.addEventListener("click", () => open(card, false));
      card.addEventListener("contextmenu", (e) => { e.preventDefault(); open(card, true); });
    });
    el.querySelector("#npc-psort")?.addEventListener("click", async () => {
      await setSetting("uiPlayerSort", getSetting("uiPlayerSort") === "name" ? "new" : "name");
      this.render();
    });
    const size = el.querySelector("#npc-size");
    const grid = el.querySelector("#npc-pgrid");
    size?.addEventListener("input", () => grid?.style.setProperty("--s", size.value));
    size?.addEventListener("change", () => setSetting("uiPlayerScale", Number(size.value)));
  }

  _activateDeck(el) {
    el.querySelector("#npc-new-card")?.addEventListener("click", () => this._startDraft(newDraft(this._folder)));

    el.querySelectorAll("[data-filter]").forEach(b => b.addEventListener("click", () => {
      this._filter = b.dataset.filter;
      this.render();
    }));
    el.querySelector("#npc-sort")?.addEventListener("click", async () => {
      await setSetting("uiGmSort", getSetting("uiGmSort") === "new" ? "name" : "new");
      this.render();
    });

    // Папки
    el.querySelector("#npc-folders-hide")?.addEventListener("click", async () => {
      await setSetting("uiFoldersCollapsed", true);
      this.render();
    });
    el.querySelector("#npc-folders-show")?.addEventListener("click", async () => {
      await setSetting("uiFoldersCollapsed", false);
      this.render();
    });
    el.querySelectorAll(".npc-fd[data-folder]").forEach(f => f.addEventListener("click", () => {
      this._folder = f.dataset.folder;
      this.render();
    }));
    el.querySelector("#npc-folder-add")?.addEventListener("click", () => this._addFolder());
    const fdList = el.querySelector(".npc-fdlist");
    if (fdList) new foundry.applications.ux.ContextMenu.implementation(fdList, ".npc-fd-real", [
      { label: L("FolderRename"), icon: '<i class="fas fa-pen"></i>', onClick: (ev, t) => this._renameFolder(t.dataset.folder) },
      { label: L("FolderDelete"), icon: '<i class="fas fa-trash"></i>', onClick: (ev, t) => this._deleteFolder(t.dataset.folder) },
    ], { jQuery: false, fixed: true });

    // Карточки: выбор, двойной щелчок — в Мастерскую, перетаскивание
    el.querySelectorAll(".npc-cell").forEach(cell => {
      const id = cell.dataset.cardId;
      cell.addEventListener("click", () => {
        if (this._selectedCardId === id) return;
        this._selectedCardId = id;
        this.render();
      });
      cell.addEventListener("dblclick", () => this._editCard(id));
      cell.addEventListener("dragstart", (e) => {
        this._dragId = id;
        e.dataTransfer.effectAllowed = "copyMove";
        e.dataTransfer.setData("text/plain", "npc-card:" + id);
        el.classList.add("npc-dragging");
      });
      cell.addEventListener("dragend", () => {
        this._dragId = null;
        el.classList.remove("npc-dragging");
        el.querySelectorAll(".drop").forEach(x => x.classList.remove("drop"));
      });
    });

    const dropTarget = (node, onDrop) => {
      node.addEventListener("dragover", (e) => {
        if (!this._dragId) return;
        e.preventDefault();
        node.classList.add("drop");
      });
      node.addEventListener("dragleave", () => node.classList.remove("drop"));
      node.addEventListener("drop", (e) => {
        e.preventDefault();
        node.classList.remove("drop");
        const id = this._dragId;
        this._dragId = null;
        if (id) onDrop(id);
      });
    };
    el.querySelectorAll(".npc-fd[data-drop]").forEach(f => dropTarget(f, id => this._moveToFolder(id, f.dataset.drop)));
    el.querySelectorAll(".npc-pl[data-drop-user]").forEach(p => dropTarget(p, id => this._giveTo(id, p.dataset.dropUser)));

    // Правая панель
    const cardId = this._selectedCardId;
    el.querySelectorAll(".npc-pl[data-user-id]").forEach(p => p.addEventListener("click", () => this._toggleHolder(cardId, p.dataset.userId)));
    const players = el.querySelector(".npc-players");
    if (players) new foundry.applications.ux.ContextMenu.implementation(players, ".npc-pl", [
      { label: L("ShowToPlayer"), icon: '<i class="fas fa-eye"></i>', onClick: (ev, t) => this._showTo(cardId, [t.dataset.userId]) },
    ], { jQuery: false, fixed: true });
    el.querySelector("#npc-give-all")?.addEventListener("click", () => this._giveAll(cardId));
    el.querySelector("#npc-show-all")?.addEventListener("click", () => {
      const ids = game.users.filter(u => !u.isGM && u.active).map(u => u.id);
      if (!ids.length) return ui.notifications.warn(L("NoActivePlayers"));
      this._showTo(cardId, ids);
    });
    el.querySelector("#npc-edit")?.addEventListener("click", () => this._editCard(cardId));
    el.querySelector("#npc-delete")?.addEventListener("click", () => this._deleteCard(cardId));
  }

  // ── Действия картотеки ──

  _openDraft(draft) {
    this._draft = draft;
    this._clean = JSON.stringify(draft);
  }

  /** Есть ли в Мастерской правка, которую не сохранили. */
  get _dirty() { return !!this._draft && JSON.stringify(this._draft) !== this._clean; }

  /** Спросить о несохранённой правке; true — её сохранили или она не нужна. */
  async _leaveDraft(options) {
    if (!this._dirty) return true;
    const name = this._draft.name.trim();
    return mayLeave(this, {
      title: L("Workshop"),
      text: name ? LF("AskSave", { name }) : L("AskSaveNoName"),
      hint: L("AskSaveHint"),
      labels: { save: L("Save"), drop: L("DontSave"), cancel: L("Cancel") },
      save: async () => {
        await this._saveDraft();
        if (!this._dirty) return true;
        this._view = "edit"; // не сохранилось (например, нет имени) — показать саму карточку
        this.render();
        return false;
      },
    }, options);
  }

  /** Открыть карточку в Мастерской; о несохранённой прежней — спросить. */
  async _startDraft(draft) {
    const old = this._draft, dirty = this._dirty;
    // Ту же карточку правим дальше, только если правка была: нетронутый черновик мог устареть
    if (!(dirty && draft.id && old.id === draft.id)) {
      if (!(await this._leaveDraft())) return;
      this._openDraft(draft);
    }
    this._view = "edit";
    this.render();
  }

  _editCard(id) {
    const card = getAllCards().find(c => c.id === id);
    if (!card) return ui.notifications.warn(L("CardGone"));
    return this._startDraft({ ...DRAFT_DEFAULTS, ...structuredClone(card), folder: card.folder ?? "", textTone: card.textTone ?? "auto" });
  }

  async _deleteCard(id) {
    const card = getAllCards().find(c => c.id === id);
    if (!card) return;
    const confirmed = await askSure({ title: L("DeleteCard"), content: LF("ConfirmDelete", { name: esc(card.name) }) });
    if (!confirmed) return;
    try {
      await changeBase(cards => ({ cards: cards.filter(c => c.id !== id) }));
      // Иначе при закрытии предложили бы сохранить удалённую. Открытую в Мастерской не трогаем: форма держится за черновик
      if (this._view !== "edit" && this._draft?.id === id) this._draft = null;
    } catch (err) {
      ui.notifications.error(LF("BaseSaveFailed", { error: err.message }));
    }
    if (this._selectedCardId === id) this._selectedCardId = null;
    scheduleRerender();
  }

  /** Карточку бросили на игрока: выдать, если её у него нет. */
  _giveTo(cardId, userId) {
    this._selectedCardId = cardId;
    return this._toggleHolder(cardId, userId, true);
  }

  async _toggleHolder(cardId, userId, give = null) {
    const card = getAllCards().find(c => c.id === cardId);
    const user = game.users.get(userId);
    if (!card || !user) return ui.notifications.warn(L("CardGone"));
    // Второй щелчок по той же плитке, пока первый не записан, отменил бы выдачу
    const key = cardId + "|" + userId;
    if (this._pending.has(key)) return;
    this._pending.add(key);
    let res;
    try { res = await setHolders(cardId, [userId], give); }
    catch (err) { return ui.notifications.error(LF("BaseSaveFailed", { error: err.message })); }
    finally { this._pending.delete(key); scheduleRerender(); }
    if (!res.changed.length) return;
    if (!res.give) return ui.notifications.info(LF("TakenFrom", { name: esc(card.name), user: esc(user.name) }));
    // Данные карточки уходят только этому игроку
    game.socket.emit(SOCKET_EVENT, { type: "receiveCard", cardId, userId, card: publicCard(card) }, { recipients: [userId] });
    ui.notifications.info(LF("GivenToPlayer", { name: esc(card.name), user: esc(user.name) }));
  }

  async _giveAll(cardId) {
    const card = getAllCards().find(c => c.id === cardId);
    if (!card) return ui.notifications.warn(L("CardGone"));
    const players = playersOf();
    if (!players.length) return ui.notifications.warn(L("NoPlayers"));
    let res;
    try { res = await setHolders(cardId, players.map(u => u.id), true); }
    catch (err) { return ui.notifications.error(LF("BaseSaveFailed", { error: err.message })); }
    finally { scheduleRerender(); }
    const ids = res.changed.filter(id => game.users.get(id)?.active);
    if (ids.length) game.socket.emit(SOCKET_EVENT, { type: "receiveCard", cardId, userId: null, card: publicCard(card) }, { recipients: ids });
    ui.notifications.info(LF("GivenToAll", { name: esc(card.name) }));
  }

  /** Показать карточку, не выдавая её: данные уходят только адресатам. */
  _showTo(cardId, userIds) {
    const card = getAllCards().find(c => c.id === cardId);
    if (!card) return ui.notifications.warn(L("CardGone"));
    const ids = userIds.filter(id => game.users.get(id)?.active);
    if (!ids.length) return ui.notifications.warn(L("PlayerOffline"));
    game.socket.emit(SOCKET_EVENT, { type: "showReveal", cardId, userId: null, card: publicCard(card) }, { recipients: ids });
    const names = ids.map(id => game.users.get(id)?.name).join(", ");
    ui.notifications.info(LF("ShownToPlayer", { name: esc(names) }));
  }

  async _moveToFolder(cardId, folderId) {
    try {
      await changeFolders(cards => {
        const c = cards.find(x => x.id === cardId);
        if (!c) return;
        if (folderId === "none") delete c.folder; else c.folder = folderId;
      });
    } catch (err) { return ui.notifications.error(LF("BaseSaveFailed", { error: err.message })); }
    // Черновик этой карточки вернул бы её в прежнюю папку; нетронутый остаётся нетронутым
    const d = this._draft;
    if (d?.id === cardId) {
      const clean = !this._dirty;
      d.folder = folderId === "none" ? "" : folderId;
      if (clean) this._clean = JSON.stringify(d);
    }
    scheduleRerender();
  }

  async _promptFolderName(title, value = "") {
    return foundry.applications.api.DialogV2.prompt({
      window: { title },
      content: '<input type="text" name="name" maxlength="40" value="' + esc(value) + '" placeholder="' + esc(L("FolderName")) + '" autofocus>',
      ok: { label: L("Save"), callback: (event, button) => button.form.elements.name.value.trim() },
      rejectClose: false,
    });
  }

  async _addFolder() {
    const name = await this._promptFolderName(L("NewFolderTitle"));
    if (!name) return;
    const id = randomId("f");
    try { await changeFolders((cards, folders) => { folders.push({ id, name }); }); }
    catch (err) { return ui.notifications.error(LF("BaseSaveFailed", { error: err.message })); }
    scheduleRerender();
  }

  async _renameFolder(id) {
    const folder = baseFolders().find(f => f.id === id);
    if (!folder) return;
    const name = await this._promptFolderName(L("FolderRename"), folder.name);
    if (!name || name === folder.name) return;
    try { await changeFolders((cards, folders) => { const f = folders.find(x => x.id === id); if (f) f.name = name; }); }
    catch (err) { return ui.notifications.error(LF("BaseSaveFailed", { error: err.message })); }
    scheduleRerender();
  }

  async _deleteFolder(id) {
    const folder = baseFolders().find(f => f.id === id);
    if (!folder) return;
    const confirmed = await askSure({ title: L("FolderDelete"), content: LF("FolderDeleteConfirm", { name: esc(folder.name) }) });
    if (!confirmed) return;
    try {
      await changeFolders((cards, folders) => {
        for (const c of cards) if (c.folder === id) delete c.folder;
        return { cards, folders: folders.filter(f => f.id !== id) };
      });
    } catch (err) { return ui.notifications.error(LF("BaseSaveFailed", { error: err.message })); }
    if (this._folder === id) this._folder = "all";
    scheduleRerender();
  }

  // ── Мастерская: слушатели ──

  _activateWorkshop(el) {
    const d = this._draft;
    const stage = el.querySelector("#npc-stage-card");

    const hookStage = () => {
      const cardEl = stage.querySelector(".npc-card");
      if (!cardEl) return;
      const textEl = cardEl.querySelector(".npc-card-text");
      const artEl = cardEl.querySelector(".npc-card-art img");
      if (textEl) {
        textEl.classList.add("draggable");
        makeDraggable(textEl, (dx, dy) => {
          d.textOffsetX += dx; d.textOffsetY += dy;
          textEl.style.left = "calc(var(--npc-text-left, 10%) + " + d.textOffsetX + "px)";
          textEl.style.top  = "calc(var(--npc-text-top, 77%) + " + d.textOffsetY + "px)";
        });
      }
      // Тянут за окно арта: рамка картинки шире окна, её невидимый край
      // не должен ловить мышь над рамкой и подписью
      const artWin = artEl?.parentElement;
      if (artEl && artWin) {
        artWin.style.cursor = "grab";
        makeDraggable(artWin, (dx, dy) => {
          d.imgOffsetX += dx; d.imgOffsetY += dy;
          artEl.style.left = d.imgOffsetX + "px";
          artEl.style.top  = d.imgOffsetY + "px";
        });
      }
      // Колесо над артом — масштаб
      cardEl.querySelector(".npc-card-art")?.addEventListener("wheel", (e) => {
        e.preventDefault();
        step("img", e.deltaY < 0 ? 1 : -1, 5);
      }, { passive: false });
    };

    // Сдвиг мышью: карточка в Мастерской увеличена, поэтому делим на масштаб.
    // Слушатели на документе окна живут только на время перетаскивания.
    const makeDraggable = (node, onMove) => {
      node.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        let sx = e.clientX, sy = e.clientY;
        const doc = node.ownerDocument;
        node.style.cursor = "grabbing";
        const move = (ev) => {
          onMove((ev.clientX - sx) / STAGE_SCALE, (ev.clientY - sy) / STAGE_SCALE);
          sx = ev.clientX; sy = ev.clientY;
        };
        const up = () => {
          node.style.cursor = "grab";
          doc.removeEventListener("mousemove", move);
          doc.removeEventListener("mouseup", up);
        };
        doc.addEventListener("mousemove", move);
        doc.addEventListener("mouseup", up);
      });
    };

    const redraw = () => {
      stage.innerHTML = cardBox(previewCard(d), STAGE_SCALE);
      hookStage();
      const set = (k, v) => { const b = el.querySelector("#npc-v-" + k); if (b) b.textContent = v; };
      set("img", d.imgScale + "%");
      set("name", d.nameFontSize + " px");
      set("desc", d.descFontSize + " px");
    };

    const LIMITS = { img: ["imgScale", 20, 300, 10], name: ["nameFontSize", 8, 30, 1], desc: ["descFontSize", 7, 18, 1] };
    const step = (key, dir, amount) => {
      const [field, min, max, def] = LIMITS[key];
      d[field] = Math.min(max, Math.max(min, d[field] + dir * (amount ?? def)));
      redraw();
    };
    el.querySelectorAll("[data-step]").forEach(b => b.addEventListener("click", () => {
      const [key, dir] = b.dataset.step.split(":");
      step(key, Number(dir));
    }));
    el.querySelector("#npc-reset")?.addEventListener("click", () => {
      Object.assign(d, {
        textOffsetX: 0, textOffsetY: 0, imgOffsetX: 0, imgOffsetY: 0, imgScale: 100,
        nameFontSize: DRAFT_DEFAULTS.nameFontSize, descFontSize: DRAFT_DEFAULTS.descFontSize,
      });
      redraw();
    });

    // Поля формы
    const name = el.querySelector("#npc-f-name");
    const desc = el.querySelector("#npc-f-desc");
    const image = el.querySelector("#npc-f-image");
    const cnt = el.querySelector("#npc-f-cnt");
    // Буквы меняем на месте: сборка карточки заново дёргала бы арт на каждой
    const retext = () => {
      const p = previewCard(d);
      stage.querySelector(".npc-card-name").textContent = p.name;
      stage.querySelector(".npc-card-desc").textContent = p.desc;
    };
    name?.addEventListener("input", () => { d.name = name.value; retext(); });
    desc?.addEventListener("input", () => { d.desc = desc.value; if (cnt) cnt.textContent = desc.value.length; retext(); });
    // Текст оборота на карточке в Мастерской не виден — без перерисовки
    const lore = el.querySelector("#npc-f-lore"), lcnt = el.querySelector("#npc-f-lcnt");
    lore?.addEventListener("input", () => { d.lore = lore.value; if (lcnt) lcnt.textContent = lore.value.length; });
    image?.addEventListener("change", () => { d.image = image.value.trim(); redraw(); });
    el.querySelector("#npc-f-browse")?.addEventListener("click", () => {
      const FP = getFilePicker();
      new FP({
        type: "image",
        current: /^data:/i.test(d.image) ? "" : d.image || "",
        callback: (path) => { d.image = path; if (image) image.value = path; redraw(); },
      }).render({ force: true });
    });
    el.querySelector("#npc-f-folder")?.addEventListener("change", (e) => { d.folder = e.target.value; });
    el.querySelectorAll(".npc-radio [data-tone]").forEach(b => b.addEventListener("click", () => {
      d.textTone = b.dataset.tone;
      el.querySelectorAll(".npc-radio [data-tone]").forEach(x => x.classList.toggle("on", x === b));
      redraw();
    }));
    el.querySelectorAll(".npc-radio [data-place]").forEach(b => b.addEventListener("click", () => {
      d.textPlace = b.dataset.place;
      el.querySelectorAll(".npc-radio [data-place]").forEach(x => x.classList.toggle("on", x === b));
      redraw();
    }));
    el.querySelectorAll(".npc-radio [data-foil]").forEach(b => b.addEventListener("click", () => {
      d.foil = b.dataset.foil === "1";
      el.querySelectorAll(".npc-radio [data-foil]").forEach(x => x.classList.toggle("on", x === b));
      redraw();
    }));
    el.querySelectorAll(".npc-frame[data-tmpl]").forEach(b => b.addEventListener("click", () => {
      const isRelief = (id) => !!getTemplates()[id]?.relief;
      const switched = isRelief(d.template) !== isRelief(b.dataset.tmpl);
      d.template = b.dataset.tmpl;
      // У объёмных рамок в форме другая строка (фольга вместо цвета подписи)
      if (switched) return this.render();
      el.querySelectorAll(".npc-frame[data-tmpl]").forEach(x => x.classList.toggle("on", x === b));
      redraw();
    }));

    // Своя рамка: файл уходит на сервер, название — имя файла
    el.querySelector("#npc-frame-file")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const path = await uploadImage(file);
        const id = randomId("tmpl");
        const label = file.name.replace(/\.[^.]+$/, "").slice(0, 40) || L("AddFrame");
        await saveCustomTemplates([...getCustomTemplates(), { id, label, file: path, builtin: false }]);
        d.template = id;
        ui.notifications.info(LF("TemplateAdded", { name: esc(label) }));
        this.render();
      } catch (err) {
        ui.notifications.error(LF("UploadFailed", { error: err.message }));
      }
    });
    const framesEl = el.querySelector(".npc-frames");
    if (framesEl) new foundry.applications.ux.ContextMenu.implementation(framesEl, ".npc-frame[data-custom]", [
      { label: L("DeleteTemplate"), icon: '<i class="fas fa-trash"></i>', onClick: (ev, t) => this._deleteTemplate(t.dataset.tmpl) },
    ], { jQuery: false, fixed: true });

    el.querySelector("#npc-back")?.addEventListener("click", () => { this._view = "deck"; this.render(); });
    el.querySelector("#npc-f-cancel")?.addEventListener("click", () => {
      this._draft = null;
      this._view = "deck";
      this.render();
    });
    el.querySelector("#npc-f-save")?.addEventListener("click", () => this._saveDraft());

    hookStage();
  }

  async _deleteTemplate(id) {
    const confirmed = await askSure({ title: L("DeleteTemplate"), content: L("ConfirmDeleteTemplate") });
    if (!confirmed) return;
    await saveCustomTemplates(getCustomTemplates().filter(t => t.id !== id));
    if (this._draft?.template === id) this._draft.template = "arcane";
    this.render();
  }

  async _saveDraft() {
    const d = this._draft;
    const name = d.name.trim();
    if (!name) return ui.notifications.warn(L("EnterName"));
    if (this._saving) return; // второй щелчок сохранил бы новую карточку дважды
    this._saving = true;
    const data = {
      name,
      desc: d.desc.trim(),
      lore: String(d.lore ?? "").trim().slice(0, LORE_MAX),
      template: d.template,
      image: d.image.trim(),
      textTone: d.textTone,
      foil: !!d.foil,
      textPlace: textPlace(d),
      textOffsetX: Math.round(d.textOffsetX), textOffsetY: Math.round(d.textOffsetY),
      imgOffsetX: Math.round(d.imgOffsetX), imgOffsetY: Math.round(d.imgOffsetY), imgScale: d.imgScale,
      nameFontSize: d.nameFontSize, descFontSize: d.descFontSize,
    };
    // Карточку могли удалить, пока её правили, — тогда сохраняем как новую,
    // а не сообщаем об успехе, потеряв правку.
    const editingId = d.id;
    const newId = randomId("card");
    let outcome;
    try {
      outcome = await changeBase(cards => {
        const idx = editingId ? cards.findIndex(c => c.id === editingId) : -1;
        const put = (c) => { if (d.folder) c.folder = d.folder; else delete c.folder; return c; };
        if (idx !== -1) { cards[idx] = put({ ...cards[idx], ...data }); return { result: "updated" }; }
        cards.push(put({ id: newId, ...data, createdAt: Date.now() }));
        return { result: editingId ? "gone" : "created" };
      });
    } catch (err) {
      return ui.notifications.error(LF("BaseSaveFailed", { error: err.message }));
    } finally { this._saving = false; }
    if (outcome === "updated") ui.notifications.info(LF("CardUpdated", { name: esc(name) }));
    else if (outcome === "gone") ui.notifications.warn(LF("CardGoneSavedNew", { name: esc(name) }));
    else ui.notifications.info(LF("CardSaved", { name: esc(name) }));

    // Пока шло сохранение, в Мастерской могли открыть другую карточку
    if (this._draft !== d) return scheduleRerender();
    // Вернуться в картотеку и показать сохранённую карточку
    this._selectedCardId = outcome === "updated" ? editingId : newId;
    const folder = d.folder || "none";
    if (this._folder !== "all" && this._folder !== folder) this._folder = "all";
    this._filter = "all";
    this._draft = null;
    this._view = "deck";
    this.render();
  }
}

function newDraft(folder) {
  const real = folder && folder !== "all" && folder !== "none" ? folder : "";
  return { ...DRAFT_DEFAULTS, id: null, folder: real };
}

function previewCard(d) {
  return { ...d, id: "preview", name: d.name || L("DefaultName"), desc: d.desc || L("DefaultDesc") };
}

/** Что можно отправить игроку: без полей, которые знает только ГМ. */
function publicCard(card) {
  return publishedFrom([card], { x: [card.id] })[0] ?? card;
}

// ── «Новые» карточки игрока (только на его компьютере) ──

function seenAll() {
  try { const v = JSON.parse(getSetting("seenCards") || "{}"); return v && typeof v === "object" ? v : {}; }
  catch { return {}; }
}

/** Просмотренные карточки. Первый раз все текущие считаются просмотренными. */
function seenIds(current) {
  const all = seenAll();
  const mine = all[game.world.id];
  if (!Array.isArray(mine)) { markSeen(current); return new Set(current); }
  return new Set(mine);
}

function markSeen(ids) {
  const all = seenAll();
  all[game.world.id] = [...ids];
  setSetting("seenCards", JSON.stringify(all));
}

// ── Перерисовка при изменениях ───────────────────────────────────────────────

let _rerenderTimer = null;
function scheduleRerender() {
  clearTimeout(_rerenderTimer);
  _rerenderTimer = setTimeout(() => {
    const app = _npcCardsAppInstance;
    if (!app?.rendered) return;
    // Мастерскую не перерисовываем: там несохранённая правка и фокус ввода
    if (game.user.isGM && app._view === "edit") return;
    app.render();
  }, 150);
}

// ── Socket handler ─────────────────────────────────────────────────────────────

/** Карточка из пакета ГМа (её id совпадает) или из выданных. */
function cardFromPacket(data) {
  const c = data.card;
  if (c && typeof c === "object" && c.id === data.cardId) return c;
  return getPublishedCards().find(c => c.id === data.cardId) ?? null;
}

function handleSocket(data, senderId) {
  // senderId подставляет сервер: карточки показывает только ГМ.
  if (!game.ready || !data || !game.users.get(senderId)?.isGM) return; // пришедшее во время загрузки ядро повторит
  if (data.type === "npc.storeChanged") {
    if (!game.user.isGM) return;
    loadBase(getPublishedCards, { force: true })
      .then(scheduleRerender)
      .catch(err => console.error("[NPC Cards] база карточек", err));
  } else if (data.type === "receiveCard" || data.type === "showReveal") {
    const isForMe = !data.userId || data.userId === game.user.id;
    if (!isForMe || game.user.isGM) return;
    const card = cardFromPacket(data);
    if (!card) return;
    setTimeout(() => showCardReveal(card), data.type === "receiveCard" ? 500 : 300);
  }
}

// ── Foundry Hooks ─────────────────────────────────────────────────────────────

Hooks.once("init", () => {
  // Expose to global scope so console/macros can access
  window.NPCCardsApp = NPCCardsApp;
  window.openNPCCards = openCardsApp;
  game.settings.register(MODULE_ID, "allCards", {
    name: "All NPC Cards",
    scope: "world",
    config: false,
    type: String,
    default: "[]",
    onChange: scheduleRerender,
  });

  game.settings.register(MODULE_ID, "playerCards", {
    name: "Player Card Collections",
    scope: "world",
    config: false,
    type: String,
    default: "{}",
    onChange: scheduleRerender,
  });

  game.settings.register(MODULE_ID, "customTemplates", {
    name: "Custom Card Templates",
    scope: "world",
    config: false,
    type: String,
    default: "[]",
  });

  // Вид окна — у каждого свой
  const client = (key, type, def) => game.settings.register(MODULE_ID, key, { scope: "client", config: false, type, default: def });
  client("uiFoldersCollapsed", Boolean, false);
  client("uiGmSort", String, "name");
  client("uiPlayerSort", String, "new");
  client("uiPlayerScale", Number, 0.7);
  client("seenCards", String, "{}");
});

// ── Кнопка и открытие окна ───────────────────────────────────────────────────

let _npcCardsAppInstance = null;

function openCardsApp() {
  if (_npcCardsAppInstance?.rendered) {
    // без перерисовки: в Мастерской может быть несохранённая правка
    const app = _npcCardsAppInstance;
    app.maximize().then(() => app.bringToFront());
    return;
  }
  _npcCardsAppInstance = new NPCCardsApp();
  _npcCardsAppInstance.render({ force: true });
}

Hooks.on("getSceneControlButtons", (controls) => {
  if (game.modules.get("burnhub")?.active) return; // с BurnHub кнопка в папке 🔥 Burn; без него — своя (видна всем)
  if (!controls.tokens?.tools) return; // слой токенов есть и у ГМа, и у игроков
  controls.tokens.tools["npc-cards-open"] = {
    name: "npc-cards-open",
    title: "NPCCARDS.ToolTitle",
    icon: "fas fa-id-card",
    button: true,
    visible: true,
    onChange: () => openCardsApp(),
  };
});

Hooks.once("setup", () => game.socket.on(SOCKET_EVENT, handleSocket));

Hooks.once("ready", () => {
  // Первый вход ГМа после обновления: перенести базу в файл и оставить
  // в общей настройке только выданные карточки
  if (game.user.isActiveGM) serial(async () => {
    if (!await ensureBase()) return;
    await moveArtToFiles();
    await syncPublished();
  }).catch(err => console.error("[NPC Cards] подготовка базы", err));
});

// ─── Экспорт для картотеки Cinema (scripts/catalog.js) ───
Hooks.once("ready", () => {
  (game.burnCinema ??= {}).openNpc = () => openCardsApp();
});

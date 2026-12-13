/** 🔥 Cinema · загрузочные экраны (прежде отдельный модуль epic-loading-screens). */

import { mayLeave } from "../../scripts/ask-close.mjs";
import { askSure } from "../../scripts/ask-sure.mjs";

// ═══════════════════════════════════════════════════════════════
//  НАСТРОЙКИ ПО УМОЛЧАНИЮ
// ═══════════════════════════════════════════════════════════════
const DEFAULT_MIN_SECS   = 1;
const DEFAULT_FADE_MS    = 800;
const DEFAULT_SHOW_TIPS  = true;
// Локализованный заголовок по умолчанию; вычисляется на момент показа (см. lang/*.json)
const defaultTipPrefix = () => game.i18n.localize("ELS.DefaultTipPrefix");
const SLIDE_MS           = 7000;
const AHEAD_MS           = 3000; // за сколько до смены готовим следующую картинку
const IDLE_TICKS         = 8; // столько смен подряд ждём, не откроется ли у кого экран
const SOCKET             = "module.burn-cinema"; // канал общий с другими частями, наши сообщения — els.*
const STALL_MS           = 15000; // столько ждём canvasReady, потом смотрим, грузится ли ещё холст
const WATCH_MS           = 2000;  // шаг повторной проверки, пока холст грузится

const MODULE_ID = "epic-loading-screens";

// Локализация: строки в lang/ru.json и lang/en.json (ключи ELS.*)
const L  = (k)    => game.i18n.localize(`ELS.${k}`);
const LF = (k, d) => game.i18n.format(`ELS.${k}`, d);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

// ═══════════════════════════════════════════════════════════════
//  IN-MEMORY КЭШ настроек
// ═══════════════════════════════════════════════════════════════
const _cache = {
  sections: null,
  bindings: null,

  getSections() {
    if (this.sections) return this.sections;
    try { this.sections = JSON.parse(game.settings.get(MODULE_ID, "sections") || "[]"); }
    catch { this.sections = []; }
    return this.sections;
  },

  getBindings() {
    if (this.bindings) return this.bindings;
    try { this.bindings = JSON.parse(game.settings.get(MODULE_ID, "bindings") || "{}"); }
    catch { this.bindings = {}; }
    return this.bindings;
  },
};

function getSections() { return _cache.getSections(); }
function getBindings() { return _cache.getBindings(); }

async function saveSections(sections) {
  _cache.sections = sections;
  await game.settings.set(MODULE_ID, "sections", JSON.stringify(sections));
}

async function saveBindings(b) {
  _cache.bindings = b;
  await game.settings.set(MODULE_ID, "bindings", JSON.stringify(b));
}

/**
 * Перемешать одинаково у всех: порядок зависит только от seed. mulberry32.
 */
function shuffleBy(arr, seed) {
  let t = seed >>> 0;
  const rnd = () => {
    t = (t + 0x6D2B79F5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), t | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function uid() { return Math.random().toString(36).slice(2, 9); }

// Привязки: ключ — id сцены или "folder:<id папки>". Сцена без своей секции
// берёт секцию ближайшей папки, потом секцию по умолчанию (или первую).
const folderKey = (id) => `folder:${id}`;

function getDefaultSection(sections = getSections()) {
  let id = "";
  try { id = game.settings.get(MODULE_ID, "defaultSection") || ""; } catch { /* нет настройки */ }
  return sections.find(s => s.id === id) ?? sections[0] ?? null;
}

/** Секция сцены и откуда она: own — своя, folder — из папки, default — по умолчанию. */
function resolveSection(scene, sections = getSections(), b = getBindings()) {
  if (!sections.length) return { section: null, from: "none" };
  const byId = (id) => (id ? sections.find(s => s.id === id) : null);
  const own = byId(b[scene?.id]);
  if (own) return { section: own, from: "own" };
  for (let f = scene?.folder; f; f = f.folder) {
    const s = byId(b[folderKey(f.id)]);
    if (s) return { section: s, from: "folder", folder: f };
  }
  return { section: getDefaultSection(sections), from: "default" };
}

function getSectionForScene(scene) { return resolveSection(scene).section; }

// ═══════════════════════════════════════════════════════════════
//  КЭШ ИЗОБРАЖЕНИЙ
// ═══════════════════════════════════════════════════════════════
// Картинки качаются по одной и только пока холст не грузит сцену: у игроков
// они идут по тому же каналу до сервера ГМа, что и карта, и десятки мегабайт
// заставок, пущенные разом, отнимали у карты полосу. Вне очереди идут только
// картинки идущего показа: они у всех одинаковые (см. _startCycle).
const ELSCache = {
  _ready: new Set(),
  _queue: [],
  _busy:  false,
  _wait:  null,

  preloadAll() {
    const run = () => {
      this._queue = [...new Set(getSections().flatMap(s => s.images ?? []))];
      this._pump();
    };
    if (typeof requestIdleCallback !== "undefined") {
      requestIdleCallback(run, { timeout: 5000 });
    } else {
      setTimeout(run, 1000);
    }
  },

  _pump() {
    if (this._busy || this._wait) return;
    while (this._queue.length && this._ready.has(this._queue[0])) this._queue.shift();
    if (!this._queue.length) return;
    if (canvas?.loading) {
      this._wait = setTimeout(() => { this._wait = null; this._pump(); }, WATCH_MS);
      return;
    }
    this._busy = true;
    this._one(this._queue.shift()).then(() => { this._busy = false; this._pump(); });
  },

  _one(url) {
    return new Promise(resolve => {
      if (!url || this._ready.has(url)) return resolve();
      const img = new Image();
      img.onload  = () => { this._ready.add(url); resolve(); };
      img.onerror = () => resolve();
      img.src = url;
    });
  },

  has(url) { return this._ready.has(url); },
};

// ═══════════════════════════════════════════════════════════════
//  OVERLAY
// ═══════════════════════════════════════════════════════════════
const ELS = {
  overlay: null, bg: null, bgNext: null,
  spinner: null, sceneName: null,
  tipsBar: null, tipPrefix: null, tipText: null,
  progressBar: null, stallLabel: null,

  _ready:        false,
  _minDone:      false,
  _stalled:      false,
  _stopCycleFn:  null,
  _onStep:       null,
  _aheadTimer:   null,
  _fade:         null,  // идущая смена картинки: { timer }
  _minTimer:     null,
  _cleanupTimer: null,
  _fallbackTimer: null,

  _build() {
    if (this.overlay) return;
    const el = document.createElement("div");
    el.id = "els-loading-overlay";
    el.innerHTML = `
      <div id="els-bg"></div>
      <div id="els-bg-next"></div>
      <div id="els-spinner">
        <div class="els-spinner-ring"></div>
        <div class="els-spinner-label">${L("Loading")}</div>
        <div class="els-stall-label"></div>
      </div>
      <div id="els-scene-name"></div>
      <div id="els-tips-bar">
        <div class="els-tip-prefix"></div>
        <div class="els-tip-text"></div>
      </div>
      <div id="els-progress-bar">
        <div id="els-progress-fill"></div>
      </div>`;
    document.body.appendChild(el);
    this.overlay     = el;
    this.bg          = el.querySelector("#els-bg");
    this.bgNext      = el.querySelector("#els-bg-next");
    this.spinner     = el.querySelector("#els-spinner");
    this.sceneName   = el.querySelector("#els-scene-name");
    this.tipsBar     = el.querySelector("#els-tips-bar");
    this.tipPrefix   = el.querySelector(".els-tip-prefix");
    this.tipText     = el.querySelector(".els-tip-text");
    this.progressBar = el.querySelector("#els-progress-fill");
    this.stallLabel  = el.querySelector(".els-stall-label");
    // Долгая загрузка: щелчок убирает экран, чтобы игрок добрался до чата
    el.addEventListener("click", () => { if (this._stalled) this._hide(); });
  },

  /** stamp — отметка активации, общая для всех клиентов: см. stampOf */
  show(scene, stamp = stampOf(scene)) {
    this._build();
    this._ready   = false;
    this._minDone = false;
    this._stopCycle();

    // Таймеры прошлого показа: его минимальный таймер скрывал новый оверлей
    // раньше времени, а отложенная очистка после скрытия стирала новый фон
    clearTimeout(this._minTimer);
    clearTimeout(this._cleanupTimer);
    clearTimeout(this._fallbackTimer);
    this._fallbackTimer = null;
    this._setStalled(false);
    this._clearBg();

    const section  = getSectionForScene(scene);
    const fadeMs   = game.settings.get(MODULE_ID, "fadeMs")   ?? DEFAULT_FADE_MS;
    const minSecs  = game.settings.get(MODULE_ID, "minSecs")  ?? DEFAULT_MIN_SECS;
    const showTips = game.settings.get(MODULE_ID, "showTips") ?? DEFAULT_SHOW_TIPS;
    const images   = section?.images ?? [];
    const tips     = showTips ? (section?.tips ?? []) : [];

    this.overlay.style.setProperty("--els-fade", `${fadeMs}ms`);
    this.overlay.classList.add("els-visible");
    requestAnimationFrame(() => this.spinner?.classList.add("els-spinner-visible"));

    // Название сцены
    // Как у ядра: игрокам — «Название в навигации», настоящее имя может выдать сюжет.
    const name = scene?.navName || scene?.name || "";
    if (this.sceneName) {
      this.sceneName.textContent = name;
      this.sceneName.classList.toggle("els-name-visible", !!name);
    }

    // Записи ГМ
    if (tips.length && this.tipPrefix) {
      this.tipPrefix.textContent = section?.prefix?.trim()
        || game.settings.get(MODULE_ID, "tipPrefix")
        || defaultTipPrefix();
      this.tipsBar?.classList.add("els-tips-visible");
    } else {
      this.tipsBar?.classList.remove("els-tips-visible");
    }

    this._startProgress(minSecs);
    this._startCycle(images, tips, fadeMs, stamp);

    // Минимальный таймер
    this._minTimer = setTimeout(() => { this._minDone = true; this._tryHide(); }, minSecs * 1000);

    this._fallbackTimer = setTimeout(() => this._watch(), STALL_MS);
  },

  // Сторож на случай, когда canvasReady не приходит. Раньше через 15 сек оверлей
  // скрывался безусловно, а большая карта у игрока на медленной связи грузится
  // дольше: под оверлеем оказывался снимок прошлой сцены, который Foundry v14
  // держит до конца загрузки, — выглядело как зависание до F5. Теперь, пока
  // холст грузится, оверлей стоит; скрываем, только если загрузки нет вовсе
  // (активировали уже открытую сцену, сцену удалили, отрисовка упала).
  _watch() {
    this._fallbackTimer = null;
    if (!this.overlay?.classList.contains("els-visible")) return;
    if (canvas?.loading || _catchUpTimer || _catchUp()) {
      this._setStalled(true);
      this._fallbackTimer = setTimeout(() => this._watch(), WATCH_MS);
      return;
    }
    console.warn("[ELS] Fallback: принудительное скрытие оверлея (canvasReady не пришёл)");
    this._hide();
  },

  _setStalled(on) {
    this._stalled = on;
    this.overlay?.classList.toggle("els-stalled", on);
    if (on && this.stallLabel) this.stallLabel.textContent = L("StillLoading");
  },

  // ── Слайды: порядок случайный, но у всех один; когда сменить — решает Lead ──
  _startCycle(images, tips, fadeMs, stamp) {
    const imgs = shuffleBy(images, stamp.seed);
    const tps  = shuffleBy(tips, stamp.seed + 1);

    let active = true;
    const alive = () => active;
    // Свёрнутая вкладка картинок не рисует и не раскодирует: её не ждём
    let ready = 0;
    const report = () => tell(stamp, document.hidden ? { away: true } : { ready });
    document.addEventListener("visibilitychange", report);
    this._stopCycleFn = () => {
      active = false;
      document.removeEventListener("visibilitychange", report);
      tell(stamp, { done: true });
    };

    // Картинка годится, только когда раскодирована: «уже скачана» ещё не значит
    // «под рукой» — сервер просит браузер перепроверить файл, и посреди загрузки
    // карты вместо слайда был бы чёрный экран.
    const pics = new Map(); // url → { img, ok }; ссылку держим, чтобы браузер не выбросил картинку
    const pic = (src) => {
      if (!pics.has(src)) {
        const img = new Image();
        img.src = src;
        pics.set(src, { img, ok: img.decode().then(
          () => { ELSCache._ready.add(src); return true; },
          () => { console.warn(`[ELS] Не удалось загрузить: ${src}`); return false; }) });
      }
      return pics.get(src).ok;
    };

    let want = -1, current = null;
    const showImage = async (i) => {
      if (!imgs.length || i === want) return;
      want = i;
      clearTimeout(this._aheadTimer);
      const src = imgs[i % imgs.length], ok = await pic(src);
      if (!active || i !== want) return;
      if (ok && src !== current) {
        current ? this._crossfade(src, fadeMs) : this._setBg(src, alive);
        current = src;
      }
      if (imgs.length < 2) return;
      // Следующую качаем, только когда эта уже на экране: по одной, чтобы не отнимать
      // канал у карты. О битой тоже докладываем — иначе из-за неё встали бы все.
      this._aheadTimer = setTimeout(async () => {
        await pic(imgs[(i + 1) % imgs.length]);
        if (active && i === want) { ready = i + 1; report(); }
      }, SLIDE_MS - AHEAD_MS);
    };

    let tip = -1;
    const showTip = (t) => {
      const text = tps[t % tps.length];
      if (!tps.length || text === tip) return;
      const first = tip === -1;
      tip = text;
      this.tipText?.classList.remove("els-tip-show");
      setTimeout(() => {
        if (!active || !this.tipText) return;
        this.tipText.innerHTML = text;
        this.tipText.classList.add("els-tip-show");
      }, first ? 350 : fadeMs * 0.6);
    };

    this._onStep = (step) => {
      if (step.id !== stamp.id) return;
      showImage(step.i);
      showTip(step.t);
    };
    report();
    this._onStep(_step.id === stamp.id ? _step : { id: stamp.id, i: 0, t: 0 });
  },

  _stopCycle() {
    if (this._stopCycleFn) { this._stopCycleFn(); this._stopCycleFn = null; }
    clearTimeout(this._aheadTimer);
    clearTimeout(this._fade?.timer);
    this._onStep = this._aheadTimer = this._fade = null;
  },

  // ── Работа с фоном ────────────────────────────────────────
  // Сюда приходят только раскодированные картинки; alive() — тот ли ещё показ.
  _setBg(src, alive) {
    const el = this.bg;
    if (!el) return;
    el.style.backgroundImage = `url("${src}")`;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (alive()) el.classList.add("els-bg-visible"); }));
  },

  _crossfade(src, fadeMs) {
    const next = this.bgNext;
    if (!next) return;
    this._settle(); // прошлая смена могла не закончиться: в свёрнутой вкладке кадров нет вовсе
    const fade = this._fade = { timer: null };

    // Ставим картинку пока next скрыт (opacity:0)
    next.style.backgroundImage = `url("${src}")`;
    // Два rAF гарантируют что браузер применил backgroundImage до анимации
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (this._fade !== fade) return;
      next.style.transition = `opacity ${fadeMs}ms ease`;
      next.style.opacity = "1";
      fade.timer = setTimeout(() => this._settle(), fadeMs + 50);
    }));
  },

  /** Закончить смену: bg подхватывает картинку, bgNext убирается мгновенно (без transition). */
  _settle() {
    if (!this._fade) return;
    clearTimeout(this._fade.timer);
    this._fade = null;
    this.bg.style.backgroundImage = this.bgNext.style.backgroundImage;
    this.bg.classList.add("els-bg-visible");
    this.bgNext.style.transition = "none";
    this.bgNext.style.opacity = "0";
    this.bgNext.style.backgroundImage = "";
  },

  _clearBg() {
    if (this.bg)     { this.bg.classList.remove("els-bg-visible"); this.bg.style.backgroundImage = ""; }
    if (this.bgNext) { this.bgNext.style.transition = "none"; this.bgNext.style.opacity = "0"; this.bgNext.style.backgroundImage = ""; }
  },

  // ── Прогресс-бар ──────────────────────────────────────────
  _startProgress(minSecs) {
    const pb = this.progressBar;
    if (!pb) return;
    pb.style.transition = "none";
    pb.style.width = "0%";
    requestAnimationFrame(() => {
      const dur = Math.max(minSecs * 1000, 800);
      pb.style.transition = `width ${dur}ms cubic-bezier(0.05, 0.1, 0.25, 1)`;
      pb.style.width = "75%";
    });
  },

  _finishProgress() {
    const pb = this.progressBar;
    if (!pb) return;
    pb.style.transition = "width 300ms ease-out";
    pb.style.width = "100%";
  },

  // ── Скрытие ───────────────────────────────────────────────
  onSceneReady() {
    this._ready = true;
    // Карта готова: сторож больше не нужен, экран уберёт минимальное время (до 30 с).
    clearTimeout(this._fallbackTimer);
    this._fallbackTimer = null;
    this._finishProgress();
    setTimeout(() => this._tryHide(), 350);
  },

  _tryHide() {
    if (this._ready && this._minDone) this._hide();
  },

  _hide() {
    this._stopCycle();
    if (this._fallbackTimer) { clearTimeout(this._fallbackTimer); this._fallbackTimer = null; }
    if (!this.overlay?.classList.contains("els-visible")) return; // уже скрыт — вторая очистка стёрла бы следующий показ
    this._setStalled(false);
    this.spinner?.classList.remove("els-spinner-visible");
    this.tipsBar?.classList.remove("els-tips-visible");
    this.sceneName?.classList.remove("els-name-visible");
    this.overlay.classList.remove("els-visible");
    this._cleanupTimer = setTimeout(() => {
      this._clearBg();
      if (this.tipText)  this.tipText.classList.remove("els-tip-show");
      if (this.progressBar) { this.progressBar.style.transition = "none"; this.progressBar.style.width = "0%"; }
    }, 600);
  },
};

// ═══════════════════════════════════════════════════════════════
//  ГЛАВНОЕ ОКНО НАСТРОЕК
// ═══════════════════════════════════════════════════════════════
// Слева — секции плитками с артом, справа — сцены деревом папок Foundry.
// Секцию можно дать сцене, папке (сцены внутри берут её сами) или сделать
// секцией по умолчанию. Всё, кроме параметров показа, сохраняется сразу.
const COLLAPSE_KEY = "els.collapsedFolders";
const IMG_EXT = [".webp", ".jpg", ".jpeg", ".png", ".gif", ".avif", ".svg"];

function cover(sec) { return sec?.images?.[0] ?? ""; }
function swatch(sec) {
  const src = cover(sec);
  return src ? `<img class="els-sw" src="${esc(src)}" onerror="this.style.visibility='hidden'" />`
             : `<span class="els-sw els-sw-empty"></span>`;
}
function sectionOptions(sections, selected, emptyLabel) {
  return [
    `<option value="">${esc(emptyLabel)}</option>`,
    ...sections.map(s => `<option value="${esc(s.id)}" ${s.id === selected ? "selected" : ""}>${esc(s.name || L("Untitled"))}</option>`),
  ].join("");
}
/** Секция папки по цепочке родителей (без секции по умолчанию). */
function folderSection(folder, sections, b) {
  for (let f = folder; f; f = f.folder) {
    const s = sections.find(x => x.id === b[folderKey(f.id)]);
    if (s) return { section: s, folder: f };
  }
  return null;
}
function treeCount(node) {
  return node.entries.length + node.children.reduce((n, c) => n + treeCount(c), 0);
}

class ELSSectionsApp extends foundry.applications.api.ApplicationV2 {
  constructor(options = {}) {
    super(options);
    this._filter  = "all";   // all | none | id секции
    this._q       = "";      // строка поиска
    this._view    = "scenes"; // scenes | params
    this._checked = new Set();
    this._bulk    = "";
    this._last    = null;    // последняя отмеченная сцена — для Shift
    try { this._collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || "[]")); }
    catch { this._collapsed = new Set(); }
  }

  static DEFAULT_OPTIONS = {
    id:  "els-sections-app",
    tag: "div",
    window: { title: "ELS.ModuleName", icon: "fas fa-photo-film", resizable: true },
    position: { width: 960, height: 700 },
    actions: {
      addSection:   ELSSectionsApp._onAddSection,
      editSection:  ELSSectionsApp._onEditSection,
      makeDefault:  ELSSectionsApp._onMakeDefault,
      pickFilter:   ELSSectionsApp._onPickFilter,
      toggleFolder: ELSSectionsApp._onToggleFolder,
      collapseAll:  ELSSectionsApp._onCollapseAll,
      toggleParams: ELSSectionsApp._onToggleParams,
      bulkAssign:   ELSSectionsApp._onBulkAssign,
      bulkClear:    ELSSectionsApp._onBulkClear,
      bulkNone:     ELSSectionsApp._onBulkNone,
      saveGlobal:   ELSSectionsApp._onSaveGlobal,
    },
  };

  /* ── Данные ─────────────────────────────────────────────── */

  _ctx() {
    const sections = getSections();
    const b = getBindings();
    const def = getDefaultSection(sections);
    const eff = new Map();
    for (const sc of game.scenes?.contents ?? []) eff.set(sc.id, resolveSection(sc, sections, b));
    const counts = new Map();
    let unbound = 0;
    for (const r of eff.values()) {
      if (r.section) counts.set(r.section.id, (counts.get(r.section.id) ?? 0) + 1);
      if (r.from !== "own" && r.from !== "folder") unbound++;
    }
    return { sections, b, def, eff, counts, unbound, total: eff.size };
  }

  /* ── Левая колонка: секции ──────────────────────────────── */

  _renderLeft(ctx) {
    const tiles = ctx.sections.map(sec => {
      const isDef = ctx.def?.id === sec.id;
      const src = cover(sec);
      return `
        <div class="els-tile ${this._filter === sec.id ? "on" : ""}" data-action="pickFilter" data-filter="${esc(sec.id)}" data-drop="${esc(sec.id)}">
          ${src ? `<img class="els-tile-img" src="${esc(src)}" onerror="this.remove()" />` : `<i class="els-tile-ph fas fa-image"></i>`}
          ${isDef ? `<span class="els-tile-def" data-tooltip="${esc(L("DefaultHint"))}">★ ${esc(L("Default"))}</span>` : ""}
          <span class="els-tile-btns">
            ${isDef ? "" : `<button type="button" data-action="makeDefault" data-id="${esc(sec.id)}" data-tooltip="${esc(L("MakeDefault"))}"><i class="fas fa-star"></i></button>`}
            <button type="button" data-action="editSection" data-id="${esc(sec.id)}" data-tooltip="${esc(L("Edit"))}"><i class="fas fa-pen"></i></button>
          </span>
          <div class="els-tile-name">${esc(sec.name || L("Untitled"))}</div>
          <div class="els-tile-meta">
            <span data-tooltip="${esc(L("ScenesTip"))}"><i class="fas fa-map"></i> ${ctx.counts.get(sec.id) ?? 0}</span>
            <span data-tooltip="${esc(L("ImagesTip"))}"><i class="fas fa-images"></i> ${sec.images?.length ?? 0}</span>
            <span data-tooltip="${esc(L("TipsTip"))}"><i class="fas fa-scroll"></i> ${sec.tips?.length ?? 0}</span>
          </div>
        </div>`;
    }).join("");

    return `
      <aside class="els-left">
        <div class="els-left-head">
          <span>${esc(L("Sections"))}</span>
          <button type="button" class="els-link" data-action="addSection"><i class="fas fa-plus"></i> ${esc(L("NewSectionBtn"))}</button>
        </div>
        <div class="els-flt ${this._filter === "all" ? "on" : ""}" data-action="pickFilter" data-filter="all">
          <span>${esc(L("AllScenes"))}</span><b>${ctx.total}</b>
        </div>
        <div class="els-flt els-flt-warn ${this._filter === "none" ? "on" : ""}" data-action="pickFilter" data-filter="none" data-tooltip="${esc(L("UnboundHint"))}">
          <span>${esc(L("Unbound"))}</span><b>${ctx.unbound}</b>
        </div>
        ${tiles || `<div class="els-first"><i class="fas fa-layer-group"></i><p>${esc(L("CreateFirst"))}</p>
          <button type="button" class="els-btn" data-action="addSection"><i class="fas fa-plus"></i> ${esc(L("AddSection"))}</button></div>`}
      </aside>`;
  }

  /* ── Правая часть: сцены деревом папок ──────────────────── */

  _renderScene(sc, depth, ctx) {
    const r = ctx.eff.get(sc.id);
    const own = r.from === "own";
    const empty = r.from === "folder" ? LF("FromFolder", { name: r.section.name || L("Untitled") })
                : r.section ? LF("ByDefault", { name: r.section.name || L("Untitled") }) : "—";
    const checked = this._checked.has(sc.id);
    const thumb = sc.thumb
      ? `<img class="els-th" src="${esc(sc.thumb)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('i'),{className:'els-th fas fa-map'}))" />`
      : `<i class="els-th fas fa-map"></i>`;
    return `
      <div class="els-row ${checked ? "chk" : ""} ${own ? "own" : `from-${r.from}`}" draggable="true"
           data-scene="${esc(sc.id)}" data-name="${esc(sc.name.toLowerCase())}" data-eff="${esc(r.section?.id ?? "")}" data-from="${r.from}"
           style="--d:${depth}">
        <input type="checkbox" class="els-cb" data-scene-cb="${esc(sc.id)}" ${checked ? "checked" : ""} />
        ${thumb}
        <span class="els-row-name" title="${esc(sc.name)}">${esc(sc.name)}${sc.active ? ` <i class="fas fa-bullseye els-active" data-tooltip="${esc(L("ActiveScene"))}"></i>` : ""}</span>
        <span class="els-pick">${swatch(r.section)}
          <select class="els-sel ${own ? "own" : ""}" data-bind="${esc(sc.id)}">${sectionOptions(ctx.sections, own ? r.section.id : "", empty)}</select>
        </span>
      </div>`;
  }

  /** Отмечены ли все сцены папки, которые сейчас видны (с вложенными). */
  _allChecked(node) {
    const all = (n) => [...n.entries, ...n.children.flatMap(all)];
    const ids = all(node).map(sc => sc.id);
    return ids.length > 0 && ids.every(id => this._checked.has(id));
  }

  _renderFolder(node, depth, ctx) {
    const f = node.folder;
    const open = !this._collapsed.has(f.id);
    const own = ctx.sections.find(s => s.id === ctx.b[folderKey(f.id)]);
    const up = folderSection(f.folder, ctx.sections, ctx.b);
    const empty = up ? LF("FromParent", { name: up.section.name || L("Untitled") }) : L("FolderNone");
    const body = [
      ...node.children.map(c => this._renderFolder(c, depth + 1, ctx)),
      ...node.entries.map(sc => this._renderScene(sc, depth + 1, ctx)),
    ].join("");
    return `
      <div class="els-folder" data-folder="${esc(f.id)}">
        <div class="els-fold-head ${own ? "own" : ""}" draggable="true" data-drag-folder="${esc(f.id)}" style="--d:${depth}">
          <input type="checkbox" class="els-cb" data-folder-cb="${esc(f.id)}" ${this._allChecked(node) ? "checked" : ""} data-tooltip="${esc(L("SelectFolder"))}" />
          <a class="els-fold-tw" data-action="toggleFolder" data-folder="${esc(f.id)}"><i class="fas fa-caret-${open ? "down" : "right"}"></i></a>
          <i class="fas fa-folder${open ? "-open" : ""} els-fold-ico" ${f.color ? `style="color:${esc(f.color.css ?? f.color)}"` : ""}></i>
          <span class="els-fold-name" data-action="toggleFolder" data-folder="${esc(f.id)}">${esc(f.name)}</span>
          <span class="els-cnt">${treeCount(node)}</span>
          <span class="els-pick">${swatch(own ?? up?.section)}
            <select class="els-sel ${own ? "own" : ""}" data-bind="${esc(folderKey(f.id))}">${sectionOptions(ctx.sections, own?.id ?? "", empty)}</select>
          </span>
        </div>
        <div class="els-fold-body">${body}</div>
      </div>`;
  }

  _renderScenes(ctx) {
    const tree = game.scenes?.tree;
    let list = "";
    if (tree) {
      list = tree.children.map(c => this._renderFolder(c, 0, ctx)).join("");
      const loose = tree.entries.map(sc => this._renderScene(sc, tree.children.length ? 1 : 0, ctx)).join("");
      if (loose && tree.children.length) {
        list += `
          <div class="els-folder els-loose" data-folder="__root">
            <div class="els-fold-head" style="--d:0">
              <span class="els-cb-pad"></span>
              <a class="els-fold-tw" data-action="toggleFolder" data-folder="__root"><i class="fas fa-caret-${this._collapsed.has("__root") ? "right" : "down"}"></i></a>
              <span class="els-fold-name" data-action="toggleFolder" data-folder="__root">${esc(L("NoFolderGroup"))}</span>
              <span class="els-cnt">${tree.entries.length}</span>
            </div>
            <div class="els-fold-body">${loose}</div>
          </div>`;
      } else list += loose;
    } else {
      list = (game.scenes?.contents ?? []).map(sc => this._renderScene(sc, 0, ctx)).join("");
    }

    const n = this._checked.size;
    const foot = n ? `
      <div class="els-foot">
        <span>${esc(LF("Selected", { n }))}</span>
        <select class="els-sel own els-bulk-sel">${sectionOptions(ctx.sections, this._bulk, L("PickSection"))}</select>
        <button type="button" class="els-btn" data-action="bulkAssign">${esc(L("Assign"))}</button>
        <button type="button" class="els-btn ghost" data-action="bulkClear" data-tooltip="${esc(L("ClearOwnHint"))}">${esc(L("ClearOwn"))}</button>
        <a class="els-link els-foot-x" data-action="bulkNone"><i class="fas fa-xmark"></i> ${esc(L("Deselect"))}</a>
      </div>` : `<div class="els-hint-line">${esc(L("ScenesHint"))}</div>`;

    return `
      <section class="els-right">
        <div class="els-list">${list || `<div class="els-empty"><p>${esc(L("NoScenes"))}</p></div>`}
          <div class="els-empty els-nomatch" hidden><p>${esc(L("NoMatches"))}</p></div>
        </div>
        ${foot}
      </section>`;
  }

  _renderParams() {
    const fadeMs   = game.settings.get(MODULE_ID, "fadeMs")    ?? DEFAULT_FADE_MS;
    const minSecs  = game.settings.get(MODULE_ID, "minSecs")   ?? DEFAULT_MIN_SECS;
    const showTips = game.settings.get(MODULE_ID, "showTips")  ?? DEFAULT_SHOW_TIPS;
    const prefix   = game.settings.get(MODULE_ID, "tipPrefix"); // пусто — у каждого на своём языке
    return `
      <section class="els-right els-params">
        <h3><i class="fas fa-sliders-h"></i> ${esc(L("Params"))}</h3>
        <div class="els-field-row"><label>${esc(L("TipPrefixLabel"))}</label><input id="g-prefix" type="text" value="${esc(prefix)}" placeholder="${esc(defaultTipPrefix())}" /></div>
        <div class="els-field-row"><label>${esc(L("MinTime"))}</label><input id="g-min-secs" type="number" value="${minSecs}" min="0" max="30" step="0.5" /></div>
        <div class="els-field-row"><label>${esc(L("FadeSpeed"))}</label><input id="g-fade-ms" type="number" value="${fadeMs}" min="100" max="3000" step="100" /></div>
        <label class="els-checkbox-row"><input id="g-show-tips" type="checkbox" ${showTips ? "checked" : ""} /> ${esc(L("ShowTips"))}</label>
        <div class="els-params-btns">
          <button type="button" class="els-btn ghost" data-action="toggleParams"><i class="fas fa-arrow-left"></i> ${esc(L("Back"))}</button>
          <button type="button" class="els-btn" data-action="saveGlobal"><i class="fas fa-save"></i> ${esc(L("Save"))}</button>
        </div>
      </section>`;
  }

  async _renderHTML(context, options) {
    const ctx = this._ctx();
    // Секцию удалили — фильтр по ней больше не имеет смысла.
    if (!["all", "none"].includes(this._filter) && !ctx.sections.some(s => s.id === this._filter)) this._filter = "all";
    const wrap = document.createElement("div");
    wrap.className = "els-app";
    wrap.innerHTML = `
      <div class="els-bar">
        <label class="els-search"><i class="fas fa-magnifying-glass"></i>
          <input type="search" class="els-q" value="${esc(this._q)}" placeholder="${esc(L("Search"))}" /></label>
        <button type="button" class="els-pill ${this._filter === "all" ? "on" : ""}" data-action="pickFilter" data-filter="all">${esc(L("AllScenes"))}</button>
        <button type="button" class="els-pill ${this._filter === "none" ? "on" : ""}" data-action="pickFilter" data-filter="none">${esc(L("Unbound"))} · ${ctx.unbound}</button>
        <button type="button" class="els-ico" data-action="collapseAll" data-tooltip="${esc(L("CollapseAll"))}"><i class="fas fa-up-down"></i></button>
        <button type="button" class="els-ico ${this._view === "params" ? "on" : ""}" data-action="toggleParams" data-tooltip="${esc(L("Params"))}"><i class="fas fa-gear"></i></button>
      </div>
      <div class="els-body">
        ${this._renderLeft(ctx)}
        ${this._view === "params" ? this._renderParams() : this._renderScenes(ctx)}
      </div>`;
    return wrap;
  }

  _replaceHTML(result, content, options) {
    // Перерисовка не должна сбрасывать прокрутку длинного списка.
    const list = content.querySelector(".els-list")?.scrollTop ?? 0;
    const left = content.querySelector(".els-left")?.scrollTop ?? 0;
    content.replaceChildren(result);
    const l = content.querySelector(".els-list"); if (l) l.scrollTop = list;
    const a = content.querySelector(".els-left"); if (a) a.scrollTop = left;
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    this._applyFilter();
  }

  /** Поиск, фильтр по секции и свёрнутые папки — без перерисовки. */
  _applyFilter() {
    const root = this.element;
    if (!root?.querySelector(".els-list")) return;
    const q = this._q.trim().toLowerCase();
    const f = this._filter;
    const filtering = !!q || f !== "all";
    let shown = 0;
    for (const row of root.querySelectorAll(".els-row")) {
      const okQ = !q || row.dataset.name.includes(q);
      const okF = f === "all" || (f === "none" ? (row.dataset.from !== "own" && row.dataset.from !== "folder") : row.dataset.eff === f);
      row.hidden = !(okQ && okF);
      if (!row.hidden) shown++;
    }
    for (const fold of root.querySelectorAll(".els-folder")) {
      const id = fold.dataset.folder;
      const body = fold.querySelector(":scope > .els-fold-body");
      if (filtering) {
        fold.hidden = !fold.querySelector(".els-row:not([hidden])");
        if (body) body.hidden = false;
      } else {
        fold.hidden = false;
        if (body) body.hidden = this._collapsed.has(id);
      }
    }
    const nm = root.querySelector(".els-nomatch");
    if (nm) nm.hidden = shown > 0 || !root.querySelector(".els-row");
  }

  _visibleRows() {
    return [...this.element.querySelectorAll(".els-row")].filter(r => r.offsetParent !== null);
  }

  async _bind(key, sectionId) {
    const b = { ...getBindings() };
    if (sectionId) b[key] = sectionId; else delete b[key];
    await saveBindings(b);
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    const root = this.element;

    root.addEventListener("input", (ev) => {
      if (!ev.target.matches(".els-q")) return;
      this._q = ev.target.value;
      this._applyFilter();
    });

    root.addEventListener("change", async (ev) => {
      const el = ev.target;
      if (el.matches(".els-bulk-sel")) { this._bulk = el.value; return; }
      if (el.matches("select[data-bind]")) {
        await this._bind(el.dataset.bind, el.value);
        return this.render();
      }
      if (el.matches("[data-folder-cb]")) {
        const fold = el.closest(".els-folder");
        for (const row of fold.querySelectorAll(".els-row")) {
          if (row.hidden) continue;
          if (el.checked) this._checked.add(row.dataset.scene); else this._checked.delete(row.dataset.scene);
        }
        return this.render();
      }
    });

    root.addEventListener("click", (ev) => {
      const cb = ev.target.closest("[data-scene-cb]");
      if (!cb) return;
      const id = cb.dataset.sceneCb;
      const on = cb.checked;
      if (ev.shiftKey && this._last) {
        const rows = this._visibleRows().map(r => r.dataset.scene);
        const a = rows.indexOf(this._last), z = rows.indexOf(id);
        if (a >= 0 && z >= 0) for (const s of rows.slice(Math.min(a, z), Math.max(a, z) + 1)) on ? this._checked.add(s) : this._checked.delete(s);
      }
      on ? this._checked.add(id) : this._checked.delete(id);
      this._last = id;
      this.render();
    });

    // Перетаскивание сцен (или папки) на плитку секции.
    root.addEventListener("dragstart", (ev) => {
      const row = ev.target.closest?.(".els-row");
      const head = ev.target.closest?.("[data-drag-folder]");
      let data = null;
      if (row) {
        const id = row.dataset.scene;
        data = { els: "scenes", ids: this._checked.has(id) ? [...this._checked] : [id] };
      } else if (head) data = { els: "folder", id: head.dataset.dragFolder };
      if (!data) return;
      ev.dataTransfer.setData("text/plain", JSON.stringify(data));
      ev.dataTransfer.effectAllowed = "link";
      root.classList.add("els-dragging");
    });
    root.addEventListener("dragend", () => {
      root.classList.remove("els-dragging");
      root.querySelectorAll(".els-tile.drop").forEach(t => t.classList.remove("drop"));
    });
    root.addEventListener("dragover", (ev) => {
      const tile = ev.target.closest?.("[data-drop]");
      if (!tile) return;
      ev.preventDefault();
      root.querySelectorAll(".els-tile.drop").forEach(t => t !== tile && t.classList.remove("drop"));
      tile.classList.add("drop");
    });
    root.addEventListener("drop", async (ev) => {
      const tile = ev.target.closest?.("[data-drop]");
      if (!tile) return;
      ev.preventDefault();
      ev.stopPropagation();
      let data;
      try { data = JSON.parse(ev.dataTransfer.getData("text/plain")); } catch { return; }
      const sec = getSections().find(s => s.id === tile.dataset.drop);
      if (!sec) return;
      const b = { ...getBindings() };
      if (data?.els === "scenes") {
        for (const id of data.ids ?? []) if (game.scenes.get(id)) b[id] = sec.id;
        await saveBindings(b);
        ui.notifications.info(LF("Assigned", { name: sec.name || L("Untitled"), n: data.ids.length }));
      } else if (data?.els === "folder") {
        const folder = game.folders.get(data.id);
        if (!folder) return;
        b[folderKey(folder.id)] = sec.id;
        await saveBindings(b);
        ui.notifications.info(LF("FolderAssigned", { folder: folder.name, name: sec.name || L("Untitled") }));
      } else return;
      this.render();
    });
  }

  /* ── Действия ───────────────────────────────────────────── */

  static async _onAddSection() {
    const sections = getSections();
    const s = { id: uid(), name: L("NewSection"), images: [], tips: [], prefix: "" };
    sections.push(s);
    await saveSections(sections);
    this.render();
    openEditor(s.id);
  }

  static _onEditSection(e, t) {
    e.stopPropagation();
    openEditor(t.dataset.id);
  }

  static async _onMakeDefault(e, t) {
    e.stopPropagation();
    await game.settings.set(MODULE_ID, "defaultSection", t.dataset.id);
    this.render();
  }

  static _onPickFilter(e, t) {
    this._filter = t.dataset.filter;
    this._view = "scenes";
    this.render();
  }

  static _onToggleFolder(e, t) {
    const id = t.dataset.folder;
    this._collapsed.has(id) ? this._collapsed.delete(id) : this._collapsed.add(id);
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...this._collapsed]));
    this.render();
  }

  static _onCollapseAll() {
    const ids = [...this.element.querySelectorAll(".els-folder")].map(f => f.dataset.folder);
    const allShut = ids.every(id => this._collapsed.has(id));
    this._collapsed = allShut ? new Set() : new Set(ids);
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...this._collapsed]));
    this.render();
  }

  static _onToggleParams() {
    this._view = this._view === "params" ? "scenes" : "params";
    this.render();
  }

  static async _onBulkAssign() {
    const sec = getSections().find(s => s.id === this._bulk);
    if (!sec) return ui.notifications.warn(L("PickSectionFirst"));
    const b = { ...getBindings() };
    for (const id of this._checked) b[id] = sec.id;
    await saveBindings(b);
    ui.notifications.info(LF("Assigned", { name: sec.name || L("Untitled"), n: this._checked.size }));
    this._checked.clear();
    this.render();
  }

  static async _onBulkClear() {
    const b = { ...getBindings() };
    for (const id of this._checked) delete b[id];
    await saveBindings(b);
    this._checked.clear();
    this.render();
  }

  static _onBulkNone() {
    this._checked.clear();
    this.render();
  }

  static async _onSaveGlobal() {
    const root = this.element;
    const num = (id, lo, hi, d) => {
      const v = root.querySelector(id)?.value;
      return v && Number.isFinite(Number(v)) ? Math.clamp(Number(v), lo, hi) : d; // 0 — тоже значение
    };
    const values = {
      tipPrefix: root.querySelector("#g-prefix")?.value.trim() ?? "",
      minSecs:   num("#g-min-secs", 0, 30, DEFAULT_MIN_SECS),
      fadeMs:    num("#g-fade-ms", 100, 3000, DEFAULT_FADE_MS),
      showTips:  !!root.querySelector("#g-show-tips")?.checked,
    };
    for (const [k, v] of Object.entries(values)) await game.settings.set(MODULE_ID, k, v);
    ui.notifications.info(L("ParamsSaved"));
  }
}

// ═══════════════════════════════════════════════════════════════
//  РЕДАКТОР СЕКЦИИ
// ═══════════════════════════════════════════════════════════════
/** Редактор один. Открыт на другой секции с несохранённым текстом — сначала спросить. */
async function openEditor(sectionId) {
  const old = foundry.applications.instances.get("els-section-edit");
  if (old?.sectionId === sectionId) return old.bringToFront();
  if (old) {
    await old.close({ animate: false });
    if (old.rendered) return old.bringToFront(); // решили остаться
  }
  return new ELSSectionEditApp(sectionId).render({ force: true });
}

/** Окно секций тоже одно: второе стёрло бы поиск и отметки первого. */
function openSections() {
  return (foundry.applications.instances.get("els-sections-app") ?? new ELSSectionsApp()).render({ force: true });
}

class ELSSectionEditApp extends foundry.applications.api.ApplicationV2 {
  constructor(sectionId) { super(); this.sectionId = sectionId; }

  /** Окно секций: его могли закрыть и открыть заново. */
  get parentApp() { return foundry.applications.instances.get("els-sections-app"); }

  static DEFAULT_OPTIONS = {
    id:  "els-section-edit",
    tag: "div",
    window: { title: "ELS.EditSection", icon: "fas fa-pen", resizable: true },
    position: { width: 560, height: "auto" },
    actions: {
      addImage:      ELSSectionEditApp._onAddImage,
      addFolder:     ELSSectionEditApp._onAddFolder,
      removeImage:   ELSSectionEditApp._onRemoveImage,
      makeDefault:   ELSSectionEditApp._onMakeDefault,
      deleteSection: ELSSectionEditApp._onDeleteSection,
      save:          ELSSectionEditApp._onSave,
    },
  };

  get title() {
    const sec = this._sec();
    return sec ? LF("EditSectionTitle", { name: sec.name || L("Untitled") }) : L("EditSection");
  }

  _sec() { return getSections().find(s => s.id === this.sectionId) ?? null; }

  async _renderHTML(context, options) {
    const sec = this._sec();
    if (!sec) return document.createElement("div");
    // Набранное, но ещё не сохранённое (добавили/убрали картинку) — не терять.
    const d = this._draft ?? { name: sec.name ?? "", prefix: sec.prefix ?? "", tips: (sec.tips ?? []).join("\n") };

    const imgs = (sec.images ?? []).map((src) => `
      <div class="els-img" title="${esc(src)}">
        <img src="${esc(src)}" loading="lazy" onerror="this.classList.add('bad')" />
        <button type="button" data-action="removeImage" data-src="${esc(src)}" data-tooltip="${esc(L("Remove"))}"><i class="fas fa-xmark"></i></button>
      </div>`).join("");

    const sections = getSections();
    const isDef = getDefaultSection(sections)?.id === sec.id;
    const b = getBindings();
    const used = (game.scenes?.contents ?? []).filter(sc => resolveSection(sc, sections, b).section?.id === sec.id);
    const names = used.slice(0, 3).map(sc => `<b>${esc(sc.name)}</b>`).join(", ");
    const more = used.length > 3 ? " " + esc(LF("UsedInMore", { n: used.length - 3 })) : "";

    const wrap = document.createElement("div");
    wrap.className = "els-app els-edit";
    wrap.innerHTML = `
      <div class="els-edit-body">
        <label class="els-cap">${esc(L("SectionName"))}</label>
        <input id="els-sec-name" type="text" value="${esc(d.name)}" placeholder="${esc(L("SectionNamePlaceholder"))}" />

        <label class="els-cap">${esc(L("ImagesHeader"))} · ${sec.images?.length ?? 0}</label>
        <p class="els-hint">${esc(L("ImagesHint"))}</p>
        ${imgs ? `<div class="els-img-grid">${imgs}</div>` : ""}
        <div class="els-img-adds">
          <button type="button" class="els-img-add" data-action="addImage"><i class="fas fa-plus"></i> ${esc(L("AddImage"))}</button>
          <button type="button" class="els-img-add" data-action="addFolder"><i class="fas fa-folder-plus"></i> ${esc(L("AddFolder"))}</button>
        </div>

        <label class="els-cap">${esc(L("TipsHeader"))}</label>
        <p class="els-hint">${L("TipsHint")}</p>
        <div class="els-field-row">
          <label>${esc(L("TipPrefixShort"))}</label>
          <input id="els-sec-prefix" type="text" value="${esc(d.prefix)}" placeholder="${esc(L("DefaultTipPrefix"))}" />
        </div>
        <textarea id="els-sec-tips" rows="6" placeholder="${L("TipsPlaceholder")}">${esc(d.tips)}</textarea>

        <div class="els-used">
          ${used.length ? `${esc(L("UsedIn"))} ${names}${more}` : esc(L("UsedNowhere"))}
          ${isDef ? ` · <span class="els-def-on">★ ${esc(L("IsDefault"))}</span>`
                  : ` · <a class="els-link" data-action="makeDefault">★ ${esc(L("MakeDefault"))}</a>`}
        </div>
      </div>
      <div class="els-edit-foot">
        <button type="button" class="els-btn ghost danger" data-action="deleteSection"><i class="fas fa-trash"></i> ${esc(L("DeleteSection"))}</button>
        <button type="button" class="els-btn" data-action="save"><i class="fas fa-save"></i> ${esc(L("Save"))}</button>
      </div>`;
    return wrap;
  }

  _replaceHTML(result, content, options) { content.replaceChildren(result); }

  /** Что сейчас в полях формы. */
  _fields() {
    const root = this.element;
    if (!root?.querySelector("#els-sec-name")) return null;
    return {
      name:   root.querySelector("#els-sec-name").value,
      prefix: root.querySelector("#els-sec-prefix")?.value ?? "",
      tips:   root.querySelector("#els-sec-tips")?.value ?? "",
    };
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    if (!this._draft) this._opened = this._fields(); // с чем сравнивать: поля как их показали
  }

  /** Есть ли в форме несохранённый текст. */
  get dirty() {
    const now = this._fields();
    return !!now && !!this._opened && !!this._sec() && Object.keys(now).some(k => now[k] !== this._opened[k]);
  }

  /** Запомнить поля формы перед перерисовкой. */
  _keepDraft() { this._draft = this._fields() ?? this._draft; }

  async close(options = {}) {
    if (this.rendered && !options.saved && this.dirty) {
      const ok = await mayLeave(this, {
        title: L("EditSection"),
        text: LF("AskSave", { name: this._sec().name || L("Untitled") }),
        hint: L("AskSaveHint"),
        labels: { save: L("Save"), drop: L("DontSave"), cancel: L("Cancel") },
        save: () => this._save(),
      }, options);
      if (!ok) return this;
    }
    return super.close(options);
  }

  async _addImages(paths) {
    const sections = getSections();
    const sec = sections.find(s => s.id === this.sectionId);
    if (!sec) return 0;
    const have = new Set(sec.images ??= []);
    const fresh = paths.filter(p => p && !have.has(p));
    if (!fresh.length) return 0;
    sec.images.push(...fresh);
    await saveSections(sections);
    this._keepDraft();
    this.render(); // без force: закрытое за это время окно само не вернётся
    this.parentApp?.render();
    return fresh.length;
  }

  static async _onAddImage() {
    const app = this;
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({
      type: "image", current: "",
      callback: async (path) => {
        if (!path) return;
        if (!(await app._addImages([path]))) ui.notifications.warn(L("AlreadyAdded"));
      },
    }).render(true);
  }

  static async _onAddFolder() {
    const app = this;
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({
      type: "folder", current: "",
      callback: async (path, picker) => {
        if (!path) return;
        try {
          const source = picker?.activeSource || "data";
          // ui/… и прочее из ядра лежит в «public», а не в «data»
          const res = await FP.browse(source, path, { extensions: IMG_EXT })
            .catch(err => (source === "data" ? FP.browse("public", path, { extensions: IMG_EXT }) : Promise.reject(err)));
          const files = (res?.files ?? []).filter(f => IMG_EXT.some(x => f.toLowerCase().split("?")[0].endsWith(x)));
          const n = await app._addImages(files);
          if (n) ui.notifications.info(LF("AddFolderDone", { n }));
          else ui.notifications.warn(L("FolderEmpty"));
        } catch (err) {
          console.warn("[ELS] папка картинок", err);
          ui.notifications.error(L("FolderError"));
        }
      },
    }).render(true);
  }

  static async _onRemoveImage(e, t) {
    const sections = getSections();
    const sec = sections.find(s => s.id === this.sectionId);
    if (!sec) return;
    // По пути, а не по номеру: второй быстрый щелчок удалил бы соседнюю картинку.
    const i = sec.images.indexOf(t.dataset.src);
    if (i < 0) return;
    sec.images.splice(i, 1);
    await saveSections(sections);
    this._keepDraft();
    this.render(); // без force: закрытое за это время окно само не вернётся
    this.parentApp?.render();
  }

  static async _onMakeDefault() {
    await game.settings.set(MODULE_ID, "defaultSection", this.sectionId);
    this._keepDraft();
    this.render(); // без force: закрытое за это время окно само не вернётся
    this.parentApp?.render();
  }

  static async _onDeleteSection() {
    const sec = this._sec();
    if (!sec) return this.close();
    const ok = await askSure({ title: L("DeleteSection"), content: esc(LF("DeleteConfirm", { name: sec.name || L("Untitled") })) });
    if (!ok) return;
    const b = { ...getBindings() };
    for (const k of Object.keys(b)) if (b[k] === sec.id) delete b[k];
    await saveBindings(b);
    await saveSections(getSections().filter(s => s.id !== sec.id));
    if (game.settings.get(MODULE_ID, "defaultSection") === sec.id) await game.settings.set(MODULE_ID, "defaultSection", "");
    this.parentApp?.render();
    this.close();
  }

  static async _onSave() {
    if (await this._save()) this.close({ saved: true });
  }

  /** Записать поля в секцию; false — секции уже нет. */
  async _save() {
    const root = this.element;
    const sections = getSections();
    const sec = sections.find(s => s.id === this.sectionId);
    if (!sec) return false;
    sec.name   = root.querySelector("#els-sec-name")?.value?.trim()   || L("Untitled");
    sec.prefix = root.querySelector("#els-sec-prefix")?.value?.trim() || "";
    sec.tips   = (root.querySelector("#els-sec-tips")?.value || "")
      .split("\n").map(s => s.trim()).filter(Boolean);
    await saveSections(sections);
    ui.notifications.info(LF("SectionSaved", { name: sec.name }));
    this.parentApp?.render();
    return true;
  }
}

// ═══════════════════════════════════════════════════════════════
//  РЕГИСТРАЦИЯ + ХУКИ
// ═══════════════════════════════════════════════════════════════
Hooks.once("init", () => {
  const reg = (key, type, def, onChange) => game.settings.register(MODULE_ID, key,
    { scope: "world", config: false, type, default: def, onChange });

  // ГМ правит секции посреди игры — у игроков кэш сбрасывается, иначе старые до F5
  reg("sections",  String,  "[]", () => { _cache.sections = null; ELSCache.preloadAll(); });
  reg("bindings",  String,  "{}", () => { _cache.bindings = null; });
  reg("defaultSection", String, ""); // пусто = первая секция
  reg("tipPrefix", String,  ""); // пусто = локализованный заголовок по умолчанию
  reg("fadeMs",    Number,  DEFAULT_FADE_MS);
  reg("minSecs",   Number,  DEFAULT_MIN_SECS);
  reg("showTips",  Boolean, DEFAULT_SHOW_TIPS);

  game.settings.registerMenu(MODULE_ID, "sectionsMenu", {
    name: "ELS.ModuleName", label: "ELS.MenuLabel",
    hint: "ELS.MenuHint",
    icon: "fas fa-layer-group", type: ELSSectionsApp, restricted: true,
  });
});

Hooks.once("ready", () => {
  ELS._build();
  ELSCache.preloadAll();
  // Запомнить стартовую сцену чтобы canvasTearDown не сработал как "смена" при смене уровня
  _activeSceneId = canvas?.scene?.id ?? game.scenes?.active?.id ?? null;
  (game.burnCinema ??= {}).openScreens = openSections; // для картотеки Cinema (scripts/catalog.js)
});

// ── Кнопка на панели инструментов ────────────────────────────
Hooks.on("getSceneControlButtons", (controls) => {
  if (game.modules.get("burnhub")?.active) return; // с BurnHub кнопка в папке 🔥 Burn
  if (!game.user?.isGM) return; // без BurnHub — своя кнопка (как раньше, только ГМ)
  controls["epic-loading-screens"] = {
    name:    "epic-loading-screens",
    title:   "Epic Loading Screens",
    icon:    "fas fa-photo-film",
    visible: true,
    order:   99,
    tools: {
      open: {
        name:    "open",
        title:   "ELS.MenuLabel",
        icon:    "fas fa-photo-film",
        button:  true,
        visible: true,
        onChange: openSections,
      },
    },
  };
});

// ── Хуки загрузки сцены ───────────────────────────────────────

// ID активной сцены. При смене уровня он НЕ меняется — при смене сцены меняется.
// Инициализируется в Hooks.once("ready") выше.
let _activeSceneId = null;

// Отметка последней активации, у всех клиентов одна: время правки сцены ставит сервер.
// Из неё и порядок картинок и записей (seed), и имя показа (id). lead — кто сменил
// сцену: его вкладка листает слайды для всех (mine — это она и есть).
const TAB = uid();
let _stamp = null;
const stampOf = (scene, options, userId = null) => {
  const seed = scene?._stats?.modifiedTime ?? 0;
  return { id: `${scene?.id}.${seed}`, seed, lead: userId, mine: !!userId && options?.elsTab === TAB };
};

Hooks.on("preUpdateScene", (_scene, changes, options) => {
  if (changes.active) options.elsTab = TAB;
});

// Раньше каждый листал сам, по часам сервера: у кого следующая картинка не успела
// скачаться, тот оставался на прежней, и за столом видели разное. Теперь ведущая
// вкладка ждёт, пока следующая картинка будет готова у всех, чей экран ещё открыт.
let _step = { id: null, i: 0, t: 0 }; // последний шаг: i — картинка, t — запись
const Lead = {
  id: null, i: 0, t: 0, idle: 0, timer: null,
  here: new Map(), // userId → до какой картинки он готов

  start(scene, id) {
    this.stop();
    const { images = [], tips = [] } = getSectionForScene(scene) ?? {};
    if (images.length < 2 && tips.length < 2) return;
    Object.assign(this, { id, i: 0, t: 0, idle: 0, timer: setInterval(() => this.tick(), SLIDE_MS) });
  },

  stop() {
    clearInterval(this.timer);
    this.id = this.timer = null;
    this.here.clear();
  },

  hear(userId, { id, ready, away, done }) {
    if (id !== this.id) return;
    if (done) this.here.delete(userId); else this.here.set(userId, away ? Infinity : ready);
  },

  tick() {
    // Открытых экранов нет. Гаснем не сразу: страница игрока могла подвиснуть на прошлой
    // карте и отозваться позже, а с погасшим ведущим она осталась бы на первой картинке
    if (!this.here.size) return ++this.idle > IDLE_TICKS ? this.stop() : undefined;
    this.idle = 0;
    this.t++;
    if ([...this.here.values()].every((ready) => ready > this.i)) this.i++;
    const step = { type: "els.step", id: this.id, i: this.i, t: this.t };
    game.socket.emit(SOCKET, step);
    onStep(step);
  },
};

function onStep(step) {
  _step = step;
  ELS._onStep?.(step);
}

/** Сказать ведущему: экран открыт и готов до картинки ready, вкладка свёрнута (away) или экран закрыт (done). */
function tell({ id, lead, mine }, msg) {
  if (mine) Lead.hear(game.user.id, { id, ...msg });
  else if (lead) game.socket.emit(SOCKET, { type: "els.tell", id, ...msg }, { recipients: [lead] });
}

Hooks.once("setup", () => game.socket.on(SOCKET, (msg, senderId) => { // senderId подставляет сервер
  if (!game.ready) return; // пришедшее во время загрузки ядро повторит
  if (msg?.type === "els.tell") Lead.hear(senderId, msg);
  else if (msg?.type === "els.step" && game.users.get(senderId)?.isGM) onStep(msg);
}));
// Игрок вышел или перезагрузил страницу — остальные его не ждут
Hooks.on("userConnected", (user, connected) => { if (!connected) Lead.here.delete(user.id); });

// Scene#view не переключает сцену, пока холст грузит прошлую (canvas.loading), —
// только предупреждает. ГМ сменил карту, пока игрок ещё грузил предыдущую, —
// игрок оставался на старой до F5. Запоминаем отказ и догоняем активную сцену,
// когда холст освободится.
let _catchUpPending = false;
let _catchUpTimer   = null;

// true — догон начат, оверлей должен остаться
function _catchUp() {
  if (!_catchUpPending) return false;
  _catchUpPending = false;
  const target = game.scenes?.active;
  if (!target || canvas?.scene?.id === target.id) return false;
  console.warn(`[ELS] Foundry отклонил переход на «${target.name}», пока грузилась прошлая сцена — догоняем`);
  const attempt = () => {
    _catchUpTimer = null;
    const scene = game.scenes?.active;
    if (!scene || canvas?.scene?.id === scene.id) return ELS.onSceneReady();
    if (canvas?.loading) { _catchUpTimer = setTimeout(attempt, 100); return; }
    if (!ELS.overlay?.classList.contains("els-visible")) ELS.show(scene, _stamp);
    scene.view();
  };
  // canvasReady приходит раньше, чем Foundry снимает canvas.loading, —
  // попытка уйдёт на следующий шаг таймера
  attempt();
  return true;
}

// updateScene active:true — единственный надёжный сигнал смены сцены.
// Здесь сразу обновляем _activeSceneId и показываем оверлей.
Hooks.on("updateScene", (scene, changes, options, userId) => {
  if (!changes.active) return;
  const stamp = stampOf(scene, options, userId);
  if (stamp.mine) Lead.start(scene, stamp.id); // листает, даже если свой экран ему не нужен
  if (game.settings.get("core", "noCanvas")) return; // холст выключен у игрока: грузить нечего, canvasReady не придёт

  // Если canvas уже показывает эту сцену и готов — смысла в оверлее нет.
  // Это случай "активировать уже просматриваемую сцену" или повторная активация.
  if (canvas?.scene?.id === scene.id && canvas?.ready) {
    _activeSceneId = scene.id;
    return;
  }

  _activeSceneId = scene.id;
  _stamp = stamp;
  // Хуки update* идут раньше, чем Foundry вызывает Scene#view, — отказ виден здесь
  if (canvas?.loading) _catchUpPending = true;
  ELS.show(scene, _stamp);
});

// canvasTearDown — резервный хук на случай если updateScene пропустили.
// Смена уровня тоже вызывает canvasTearDown, но canvas.scene.id остаётся прежним.
// Поэтому показываем оверлей ТОЛЬКО если scene ID изменился.
// И только если открывают именно активную сцену: ГМ мог просто заглянуть в другую.
Hooks.on("canvasTearDown", (_canvas, { nextScene } = {}) => {
  if (ELS.overlay?.classList.contains("els-visible")) return;
  if (!nextScene?.active || nextScene.id === _activeSceneId) return;
  _activeSceneId = nextScene.id;
  ELS.show(nextScene);
});

// canvasReady — скрываем оверлей.
// Срабатывает и после смены сцены, и после смены уровня —
// но если оверлей не показан (смена уровня), _hide() не вызовется.
// Если догрузилась не та сцена (переход был отклонён) — оверлей остаётся до нужной.
Hooks.on("canvasReady", () => {
  if (_catchUp()) return;
  ELS.onSceneReady();
});

window.ELS = ELS;

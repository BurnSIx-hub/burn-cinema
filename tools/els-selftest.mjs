/**
 * Epic Loading Screens — самопроверка смены сцены без Foundry.
 *
 * Запуск из папки модуля:  node tools/els-selftest.mjs [путь к main.js]
 *
 * Каждый сценарий грузит els/scripts/main.js в чистую песочницу с заглушками
 * DOM и Foundry и с ручными часами. Холст повторяет порядок Foundry v14:
 * Scene#view отказывает, пока canvas.loading; хуки update* идут раньше view;
 * canvasReady приходит раньше, чем снимается canvas.loading. Проверяются
 * долгая загрузка, отказ в переходе, сбой отрисовки, щелчок по экрану,
 * таймеры прошлого показа и фоновая подгрузка картинок. Код выхода 0 —
 * всё прошло.
 */

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mainPath = process.argv[2] ? resolve(process.argv[2]) : join(root, "els/scripts/main.js");
// vm.runInContext не знает import; окна редактора здесь не открываются
const code = readFileSync(mainPath, "utf8").replace(/^import .*$/gm, "");
const ru = JSON.parse(readFileSync(join(root, "els/lang/ru.json"), "utf8"));
const en = JSON.parse(readFileSync(join(root, "els/lang/en.json"), "utf8"));

/* --------------------------------- Часы ---------------------------------- */

function makeClock() {
  let now = 0, seq = 0;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
  const setTimeout = (fn, ms = 0, ...a) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, ms || 0), fn, a }); return id; };
  return {
    get now() { return now; },
    setTimeout,
    clearTimeout: (id) => { timers.delete(id); },
    setInterval: (fn, ms) => {
      const h = { id: 0 };
      const go = () => { h.id = setTimeout(() => { go(); fn(); }, ms); };
      go();
      return h;
    },
    clearInterval: (h) => { if (h) timers.delete(h.id); },
    get size() { return timers.size; },
    async until(t) {
      for (;;) {
        await flush();
        let next = null;
        for (const [id, tm] of timers) {
          if (tm.at > t) continue;
          if (!next || tm.at < next[1].at || (tm.at === next[1].at && id < next[0])) next = [id, tm];
        }
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn(...next[1].a);
      }
      now = Math.max(now, t);
      await flush();
    }
  };
}

/* ---------------------------------- DOM ---------------------------------- */

class El {
  constructor(id = "", cls = "") {
    this.id = id;
    this.cls = new Set(cls.split(/\s+/).filter(Boolean));
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.children = [];
    this.textContent = "";
    this.listeners = {};
    this._html = "";
    const c = this.cls;
    this.classList = {
      add: (...n) => n.forEach(x => c.add(x)),
      remove: (...n) => n.forEach(x => c.delete(x)),
      contains: (n) => c.has(n),
      toggle: (n, on) => { const v = on ?? !c.has(n); v ? c.add(n) : c.delete(n); return v; }
    };
  }
  set innerHTML(html) {
    this._html = html;
    this.children = [...html.matchAll(/<(?:div|button type="button")\s+(id|class)="([^"]+)"/g)]
      .map(m => m[1] === "id" ? new El(m[2]) : new El("", m[2]));
  }
  get innerHTML() { return this._html; }
  querySelector(sel) {
    return this.children.find(c => sel[0] === "#" ? c.id === sel.slice(1) : c.cls.has(sel.slice(1))) ?? null;
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn); }
  dispatch(type) { for (const fn of this.listeners[type] ?? []) fn({}); }
}

/* -------------------------------- Мир ------------------------------------ */

const SECTIONS = [
  { id: "s1", name: "Город", images: ["a.webp", "b.webp", "c.webp", "d.webp"], tips: ["t1", "t2"], prefix: "" },
  { id: "s2", name: "Пещера", images: ["e.webp", "f.webp"], tips: ["t3"], prefix: "" }
];

// bus — сокет: общий на стол; по умолчанию за столом один ГМ
function makeWorld({ minSecs = 5, imgMs = 3000, loadMs = {}, late = 0, broken = [], clock = makeClock(), bus = [], me = "gm", start = "A", entry = "" } = {}) {
  const hooks = {};
  const Hooks = {
    on: (n, fn) => (hooks[n] ??= []).push(fn),
    once: (n, fn) => (hooks[n] ??= []).push(fn),
    callAll: (n, ...a) => { for (const fn of hooks[n] ?? []) fn(...a); return true; },
    call: (n, ...a) => { for (const fn of hooks[n] ?? []) if (fn(...a) === false) return false; return true; }
  };

  const settings = { sections: JSON.stringify(SECTIONS), bindings: "{}", tipPrefix: "", fadeMs: 800, minSecs, showTips: true };
  const onChange = {};
  const scenes = new Map();
  const refused = [];
  const draws = [];
  const warns = [];
  const images = { started: [], active: 0, maxActive: 0 };
  const net = { busy: 0, quiet: 0 };
  const page = { reloads: 0, text: "", apps: new Map(), server: Promise.resolve(true) }; // text — недописанное в чате
  const store = new Map();
  const pixi = new Map(); // раскодированные картинки
  // Как в ядре: draw — на прототипе (модули оборачивают его там), tearDown зовёт хук
  const proto = { draw, async tearDown(o) { await null; canvas.loading = canvas.ready = false; Hooks.callAll("canvasTearDown", canvas, o); } };
  const canvas = Object.assign(Object.create(proto), { scene: null, ready: false, loading: false });

  // Страница подвисла: таймеры и сообщения копятся и выполняются разом, когда отвиснет
  let frozen = 0;
  const run = (h, fn, a) => { if (clock.now < frozen) h.id = clock.setTimeout(() => run(h, fn, a), frozen - clock.now); else fn(...a); };
  const own = {
    setTimeout: (fn, ms, ...a) => { const h = {}; h.id = clock.setTimeout(() => run(h, fn, a), ms); return h; },
    clearTimeout: (h) => { if (h) clock.clearTimeout(h.id); }
  };

  // Scene#view: отказ, пока холст грузит прошлую сцену
  async function view(scene) {
    if (canvas.loading) { refused.push(scene.id); return; }
    if (canvas.scene?.id !== scene.id) await canvas.draw(scene).catch(() => {});
  }

  // Canvas#draw в порядке v14
  async function draw(scene) {
    const wasReady = canvas.ready;
    canvas.ready = false;
    canvas.loading = true;
    if (wasReady) { await proto.tearDown({ nextScene: scene }); canvas.loading = true; }
    canvas.scene = scene;
    draws.push(scene.id);
    Hooks.callAll("canvasInit", canvas);
    if (scene.broken) { scene.broken--; throw new Error("упала до файлов"); } // canvas.loading так и остаётся
    if (!scene.dead && !scene.decode) net.busy++; // dead — файлы пришли, а отрисовка встала
    if (scene.decode) for (let i = 0; i < scene.decode; i++) { await new Promise(r => clock.setTimeout(r, 10000)); pixi.set({}, 1); } // сети нет, идёт раскодирование
    else await new Promise(r => clock.setTimeout(r, scene.dead ? 1e9 : loadMs[scene.id] ?? 1000));
    if (!scene.dead && !scene.decode) net.busy--;
    if (scene.fail) { if (scene.fail !== true) scene.fail--; canvas.loading = false; return; } // «Texture loading failed»
    canvas.ready = true;
    Hooks.call("canvasReady", canvas);
    await scene.region?.(); // #handleRegionBehaviorViewedEvents: скрипт области может ждать ответа игрока
    await Promise.resolve();
    canvas.loading = false;
  }

  for (const id of ["A", "B", "C"]) scenes.set(id, { id, name: id, active: false, fail: false, view() { return view(this); } });

  // ГМ активирует сцену: хук updateScene, затем Scene#_onActivate → view
  function activate(id, seed = 1000, options = null) {
    for (const s of scenes.values()) s.active = false;
    const s = scenes.get(id);
    s.active = true;
    s._stats = { modifiedTime: seed };
    if (!options) Hooks.call("preUpdateScene", s, { active: true }, options = {}, "gm"); // у ГМа, до отправки
    const arrive = () => {
      Hooks.callAll("updateScene", s, { active: true }, options, "gm");
      Promise.resolve().then(() => view(s));
    };
    late ? clock.setTimeout(arrive, late) : arrive();
    return options;
  }

  const done = new Set();
  class FakeImage {
    set src(url) {
      this._src = url;
      if (done.has(url)) return; // из кэша браузера — не закачка
      images.started.push({ url, at: clock.now, duringLoad: canvas.loading });
      images.active++;
      images.maxActive = Math.max(images.maxActive, images.active);
      clock.setTimeout(() => { images.active--; done.add(url); this.onload?.(); }, imgMs);
    }
    get src() { return this._src; }
    async decode() { if (broken.includes(this._src)) throw new Error("404"); while (!done.has(this._src) || tab.hidden) await new Promise(r => clock.setTimeout(r, 10)); }
  }

  const registry = [];
  const document = {
    listeners: {}, addEventListener: El.prototype.addEventListener, removeEventListener: El.prototype.removeEventListener,
    get hidden() { return tab.hidden; },
    body: { appendChild(el) { registry.push(el, ...el.children); } },
    createElement: () => new El(),
    querySelectorAll: (sel) => (page.text && sel.startsWith("#chat-message") ? [{ value: `<p>${page.text}</p>`, textContent: "Format" }] : sel.startsWith("#chat-message") ? [{ value: "<p></p>", textContent: "Format" }] : []),
    getElementById: (id) => registry.find(e => e.id === id) ?? null,
    querySelector: (sel) => registry.find(e => sel[0] === "#" ? e.id === sel.slice(1) : e.cls.has(sel.slice(1))) ?? null
  };

  const game = {
    ready: true,
    i18n: {
      localize: (k) => ru[k] ?? k,
      format: (k, d = {}) => (ru[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => String(d[n] ?? `{${n}}`))
    },
    // Мировая настройка: onChange срабатывает у всех клиентов, как в Foundry
    settings: {
      register(ns, key, data) { onChange[key] = data.onChange; },
      registerMenu() {},
      get: (ns, key) => settings[key],
      set: async (ns, key, v) => { settings[key] = v; onChange[key]?.(v); }
    },
    scenes: {
      get active() { return [...scenes.values()].find(s => s.active) ?? null; },
      get: (id) => scenes.get(id),
      get contents() { return [...scenes.values()]; }
    },
    modules: { get: () => undefined },
    user: { isGM: me === "gm", id: me },
    users: { get: (id) => ({ id, isGM: id === "gm" }) },
    socket: {
      on: (ch, fn) => bus.push({ me, fn: (...a) => own.setTimeout(fn, 0, ...a) }),
      emit: (ch, msg, { recipients } = {}) => {
        for (const c of bus) if (c.me !== me && (!recipients || recipients.includes(c.me))) clock.setTimeout(() => c.fn(structuredClone(msg), me), 40);
      }
    }
  };

  // Вкладка свёрнута: браузер копит requestAnimationFrame и отдаёт всё разом при возврате
  const tab = { hidden: false, held: [] };
  const raf = (cb) => (tab.hidden ? tab.held.push(cb) : own.setTimeout(cb, 16));

  const sandbox = {
    Hooks, game, canvas, document,
    foundry: { applications: { api: { ApplicationV2: class {} }, instances: page.apps } },
    ui: { notifications: { info() {}, warn() {} } },
    FilePicker: class {},
    Image: FakeImage,
    net, watchLoading() {}, reachable: () => page.server, PIXI: { Assets: { cache: { _cache: pixi } } },
    location: { origin: "http://x", reload: () => { page.reloads++; } },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    performance: { now: () => clock.now },
    setTimeout: own.setTimeout,
    clearTimeout: own.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    requestAnimationFrame: raf,
    requestIdleCallback: (cb) => clock.setTimeout(cb, 50),
    console: { log() {}, warn: (...a) => warns.push(a.join(" ")), error: (...a) => warns.push(a.join(" ")) }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: mainPath });

  // Мир загружен: игрок стоит на активной сцене A
  const A = scenes.get("A");
  A.active = true;
  canvas.scene = scenes.get(start);
  canvas.ready = entry !== "fail"; // fail — первая же карта после входа не нарисовалась
  if (entry === "fail") canvas.scene.fail = true;
  Hooks.callAll("init");
  Hooks.callAll("setup");
  if (entry === "fail") Hooks.callAll("canvasInit", canvas);
  Hooks.callAll("ready");

  const ELS = sandbox.ELS;
  return {
    clock, canvas, scenes, refused, draws, warns, images, activate, draw: (s) => canvas.draw(s), proto, ELS, game, page,
    visible: () => !!ELS.overlay?.cls.has("els-visible"),
    stalled: () => !!ELS.overlay?.cls.has("els-stalled"),
    hideTab: () => { tab.hidden = true; El.prototype.dispatch.call(document, "visibilitychange"); },
    showTab: () => { tab.hidden = false; tab.held.splice(0).forEach(raf); El.prototype.dispatch.call(document, "visibilitychange"); },
    quit: () => { bus.splice(bus.findIndex((c) => c.me === me), 1); }, // страницы больше нет
    freeze: (ms) => { frozen = clock.now + ms; },
    leave: (id) => Hooks.callAll("userConnected", { id }, false),
    click: () => ELS.overlay.dispatch("click")
  };
}

/* -------------------------------- Проверки -------------------------------- */

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
}

// 1. Обычная смена сцены: экран держится minSecs и уходит после canvasReady
{
  const w = makeWorld({ loadMs: { B: 3000 } });
  w.activate("B");
  await w.clock.until(100);
  check("обычная: экран показан", w.visible());
  await w.clock.until(4000);
  check("обычная: держится до minSecs", w.visible());
  await w.clock.until(5500);
  check("обычная: скрыт после minSecs", !w.visible());
  check("обычная: на сцене B", w.canvas.scene.id === "B");
}

// 2. Большая карта грузится 40 сек — экран не уходит на 15-й секунде
{
  const w = makeWorld({ loadMs: { B: 40000 } });
  w.activate("B");
  await w.clock.until(16000);
  check("долгая: экран стоит после 15 сек, пока холст грузится", w.visible());
  check("долгая: отмечена долгая загрузка", w.stalled());
  check("долгая: подпись о долгой загрузке", w.ELS.stallLabel?.textContent === ru["ELS.StillLoading"],
    JSON.stringify(w.ELS.stallLabel?.textContent));
  await w.clock.until(39000);
  check("долгая: стоит до конца загрузки", w.visible());
  await w.clock.until(41000);
  check("долгая: скрыт после canvasReady", !w.visible());
  check("долгая: подпись снята", !w.stalled());
}

// 3. Отрисовка упала: перерисовываем сами; не вышло — экран стоит, снимок старой карты не виден, есть кнопка
{
  const helping = (w) => w.ELS.overlay.cls.has("els-helping");
  let w = makeWorld({ loadMs: { B: 2000 } });
  w.scenes.get("B").fail = 1;
  w.activate("B");
  await w.clock.until(12000);
  check("сбой раз: карта перерисована сама", w.canvas.ready && w.canvas.scene.id === "B" && w.draws.join() === "B,B", w.draws.join());
  check("сбой раз: экран скрыт", !w.visible());

  // Не вышло и со второго раза: страница перезагружается сама, но не по кругу
  w = makeWorld({ loadMs: { B: 2000, C: 1000 } });
  w.scenes.get("B").fail = true;
  w.activate("B");
  await w.clock.until(30000);
  check("сбой навсегда: экран не уходит на старую карту", w.visible());
  check("сбой навсегда: попыток не больше двух", w.draws.join() === "B,B,B", w.draws.join());
  check("сбой навсегда: страница перезагружена сама", w.page.reloads === 1 && !helping(w), `перезагрузок ${w.page.reloads}`);
  w.activate("B", 2000);
  await w.clock.until(60000);
  check("сбой навсегда: второй раз подряд — кнопка, а не круг", w.page.reloads === 1 && w.visible() && helping(w), `перезагрузок ${w.page.reloads}`);
  check("сбой навсегда: сказано, что не загрузилась", w.ELS.stallLabel.textContent === ru["ELS.LoadFailed"], w.ELS.stallLabel.textContent);
  w.activate("C", 3000);
  await w.clock.until(75000);
  check("сбой навсегда: следующая карта открывается", w.canvas.scene.id === "C" && w.canvas.ready && !w.visible());

  w = makeWorld({ loadMs: { B: 2000 } });
  w.page.text = "пишу в чат";
  w.scenes.get("B").fail = true;
  w.activate("B");
  await w.clock.until(30000);
  check("сбой навсегда: недописанный текст не теряется", w.page.reloads === 0 && helping(w));
  w.page.text = "";
  await w.clock.until(900000);
  check("сбой навсегда: показали кнопку — сами уже не перезагружаем", w.page.reloads === 0 && helping(w), `${w.page.reloads}`);

  // Файлы пришли, а отрисовка встала
  w = makeWorld();
  w.scenes.get("B").dead = true;
  w.activate("B");
  await w.clock.until(20000);
  check("встала: 20 с ждём", w.visible() && !w.page.reloads);
  w.activate("C", 2000);
  await w.clock.until(55000);
  check("встала: до минуты ждём", !w.page.reloads);
  await w.clock.until(70000);
  check("встала: страница перезагружена сама", w.page.reloads === 1, `перезагрузок ${w.page.reloads}`);

  // Сети нет, но картинки раскодируются: карта рисуется честно
  w = makeWorld();
  w.scenes.get("B").decode = 20;
  w.activate("B");
  await w.clock.until(210000);
  check("долгая отрисовка: страницу не трогаем", !w.page.reloads && w.canvas.ready && !w.visible(), `перезагрузок ${w.page.reloads}`);

  // Две карты подряд, каждая рисуется молча по 40 с
  w = makeWorld();
  for (const id of ["B", "C"]) w.scenes.get(id).decode = 1;
  for (let t = 0; t < 12; t++) { w.activate(t % 2 ? "B" : "C", 2000 + t); await w.clock.until((t + 1) * 12000); }
  check("карта за картой: ожидание не копится", !w.page.reloads, `перезагрузок ${w.page.reloads}`);

  // Игрок убрал экран щелчком, а карта упала или встала
  w = makeWorld({ loadMs: { B: 20000 } });
  w.scenes.get("B").fail = 1;
  w.activate("B");
  await w.clock.until(16500);
  w.click();
  check("щелчок: экран убран", !w.visible());
  await w.clock.until(60000);
  check("щелчок и сбой: карта поднята", w.canvas.ready && w.draws.join() === "B,B", w.draws.join());
  w = makeWorld();
  w.scenes.get("B").dead = true;
  w.draw(w.scenes.get("B"));
  await w.clock.until(90000);
  check("встала без экрана: не бросаем", w.page.reloads === 1, `перезагрузок ${w.page.reloads}`);

  // Экрана нет, карта не рисуется никогда: не по кругу
  w = makeWorld();
  w.page.text = "x";
  w.scenes.get("A").fail = true;
  w.draw(w.scenes.get("A"));
  await w.clock.until(300000);
  check("сбой без экрана навсегда: две перерисовки и кнопка", w.draws.join() === "A,A,A" && helping(w), w.draws.join());

  // Первая карта после входа не нарисовалась: canvasTearDown не приходил
  w = makeWorld({ entry: "fail" });
  w.page.text = "x";
  await w.clock.until(60000);
  check("вход: пробуем и говорим, а не оставляем пустоту", w.draws.join() === "A,A" && helping(w), w.draws.join());

  // Файлы ещё идут — не трогаем, сколько бы ни длилось
  w = makeWorld({ loadMs: { B: 300000 } });
  w.activate("B");
  await w.clock.until(290000);
  check("медленная сеть: ждём, страницу не трогаем", w.visible() && w.stalled() && !helping(w) && !w.page.reloads);
  await w.clock.until(305000);
  check("медленная сеть: карта открылась", !w.visible() && w.canvas.ready);
}

// 3в. Что нашла вторая проверка кода
{
  const helping = (w) => w.ELS.overlay?.cls.has("els-helping") && w.ELS.spinner.cls.has("els-spinner-visible");

  let w = makeWorld();
  w.page.text = "x";
  w.scenes.get("A").fail = true;
  w.draw(w.scenes.get("A"));
  await w.clock.until(60000);
  check("сбой без экрана: надпись и кнопку видно", w.visible() && helping(w));

  // Мастер убрал экран и открыл другую карту, упала и она
  w.click();
  w.scenes.get("C").fail = 1;
  const n = w.draws.length;
  w.draw(w.scenes.get("C"));
  await w.clock.until(90000);
  check("после сдачи: следующую карту снова поднимаем", w.canvas.ready && w.canvas.scene.id === "C" && w.draws.length === n + 2, w.draws.join());

  // Карта ожила и вскоре упала опять
  w = makeWorld();
  w.page.text = "x";
  w.scenes.get("A").fail = true;
  w.draw(w.scenes.get("A"));
  await w.clock.until(60000);
  w.scenes.get("A").fail = false;
  w.draw(w.scenes.get("A"));
  await w.clock.until(90000);
  check("ожила после сдачи: экран ушёл", w.canvas.ready && !w.visible());
  w.scenes.get("A").fail = true;
  w.draw(w.scenes.get("A"));
  await w.clock.until(200000);
  check("ожила и упала снова: не молчим", w.visible() && helping(w));
  check("ожила и упала снова: не по кругу", w.draws.length <= 7, w.draws.join());

  // Скрипт области ждёт ответа игрока: карта готова, окно не закрываем и страницу не трогаем
  w = makeWorld({ minSecs: 1, loadMs: { B: 2000 } });
  let answer;
  w.scenes.get("B").region = () => new Promise((ok) => { answer = ok; });
  w.activate("B");
  await w.clock.until(9000);
  check("область ждёт ответа: экран ушёл", !w.visible() && w.canvas.loading);
  await w.clock.until(300000);
  check("область ждёт ответа: страницу не трогаем", !w.page.reloads && !w.visible() && w.draws.join() === "B", `${w.page.reloads} ${w.draws.join()}`);
  answer();
  await w.clock.until(310000);
  w.activate("C");
  await w.clock.until(330000);
  check("область ответила: следующая карта открывается", w.canvas.scene.id === "C" && !w.visible());

  // Отрисовка прервалась до файлов: отметку «грузится» никто не снял
  w = makeWorld({ loadMs: { B: 2000 } });
  w.scenes.get("B").broken = 1;
  w.activate("B");
  await w.clock.until(25000);
  check("прервалась: холст освобождён, карта поднята", w.canvas.ready && w.canvas.scene.id === "B" && !w.visible() && !w.page.reloads, w.draws.join());

  // Связи нет — страницу перезагрузим, когда вернётся; ожила сама — не трогаем
  w = makeWorld();
  let back;
  w.page.server = new Promise((ok) => { back = ok; });
  w.scenes.get("B").dead = true;
  w.activate("B");
  await w.clock.until(200000);
  check("связи нет: страницу не теряем", !w.page.reloads && w.visible());
  back(true);
  await w.clock.until(201000);
  check("связь вернулась: страница перезагружена", w.page.reloads === 1, `${w.page.reloads}`);

  // Несохранённая карточка или секция
  w = makeWorld();
  w.page.apps.set("npc", { _dirty: true });
  w.scenes.get("B").fail = true;
  w.activate("B");
  await w.clock.until(60000);
  check("несохранённая карточка: кнопка вместо перезагрузки", !w.page.reloads && helping(w));
}

// 3а. Другой модуль рисует карту второй раз (FA Nexus): экран ждёт конца
{
  let w = makeWorld({ minSecs: 1, loadMs: { B: 2000 } });
  w.activate("B");
  await w.clock.until(2200);
  w.draw(w.scenes.get("B"));
  await w.clock.until(4100);
  check("вторая отрисовка: экран стоит", w.visible());
  await w.clock.until(6000);
  check("вторая отрисовка: экран ушёл после неё", !w.visible() && w.canvas.ready);

  // FA Nexus: Canvas#draw обёрнут, 6 с доделывает плитки, ждёт кадр и рисует ещё раз
  w = makeWorld({ minSecs: 1, loadMs: { B: 2000 } });
  const core = w.proto.draw;
  let again = false;
  w.proto.draw = async function (s) {
    await core.call(this, s);
    if (again) return;
    await new Promise((r) => w.clock.setTimeout(r, 6000));
    again = true;
    w.clock.setTimeout(() => w.canvas.draw(s), 16);
  };
  w.activate("B");
  await w.clock.until(9000);
  check("обёртка: экран стоит, пока модуль доделывает", w.visible() && w.draws.join() === "B,B", w.draws.join());
  await w.clock.until(12000);
  check("обёртка: экран ушёл после второй отрисовки", !w.visible() && w.canvas.ready);

  // Модуль не закончит никогда — экран всё равно уходит
  w = makeWorld({ minSecs: 1, loadMs: { B: 2000 } });
  const base = w.proto.draw;
  w.proto.draw = async function (s) { await base.call(this, s); await new Promise(() => {}); };
  w.activate("B");
  await w.clock.until(30000);
  check("обёртка зависла: экран ушёл", !w.visible());

  // Вторая отрисовка падает каждый раз: не по кругу
  w = makeWorld({ minSecs: 1, loadMs: { B: 1000 } });
  w.page.text = "x";
  const raw = w.proto.draw;
  let second = false;
  w.proto.draw = async function (s) {
    await raw.call(this, s);
    if (second || !w.canvas.ready) return;
    second = true; s.fail = 1;
    w.clock.setTimeout(() => w.canvas.draw(s).then(() => { second = false; }), 16);
  };
  w.activate("B");
  await w.clock.until(200000);
  check("вторая падает всегда: не больше двух попыток", w.draws.length <= 6, `${w.draws.length}`);

  w = makeWorld({ minSecs: 1, loadMs: { B: 2000 } });
  w.activate("B");
  await w.clock.until(2200);
  w.scenes.get("B").fail = 1;
  w.draw(w.scenes.get("B"));
  await w.clock.until(15000);
  check("вторая отрисовка упала: карта поднята", w.canvas.ready && !w.visible(), w.draws.join());

  w = makeWorld({ minSecs: 1, loadMs: { B: 1000 } });
  w.activate("B");
  await w.clock.until(8000);
  check("упала без экрана: экран уже ушёл", !w.visible());
  w.scenes.get("B").fail = 1;
  w.draw(w.scenes.get("B"));
  await w.clock.until(20000);
  check("упала без экрана: карта поднята", w.canvas.ready, w.draws.join());
}

// 3б. Присмотр за скачиванием (loader.mjs): сервер ведёт себя по списку plan
{
  const src = readFileSync(join(root, "els/scripts/loader.mjs"), "utf8").replace(/^export /gm, "");
  const net = (plan, { down = () => false, cores = 4 } = {}) => { // down — связи нет
    const clock = makeClock(), asked = [], warns = [], probes = [];
    let open = 0, most = 0;
    const box = {
      foundry: { utils: { getRoute: (p) => `/vtt/${p}` } }, clearTimeout: clock.clearTimeout, URL, Blob, Response, AbortController, clearInterval: clock.clearInterval, setInterval: clock.setInterval, setTimeout: clock.setTimeout,
      navigator: { hardwareConcurrency: cores }, performance: { getEntriesByType: () => [{ nextHopProtocol: "h2" }] },
      location: { href: "https://host/game", origin: "https://host" }, console: { warn: (m) => warns.push(m) },
      fetch: (url, o = {}) => {
        const hang = () => new Promise((_, no) => o.signal.addEventListener("abort", () => no(Object.assign(new Error("abort"), { name: "AbortError" }))));
        if (o.method === "HEAD") probes.push({ url, o });
        if (o.method === "HEAD") return down(clock.now) ? hang() : Promise.resolve({ ok: true });
        if (down(clock.now)) { asked.push({ at: clock.now, url, cache: o.cache }); return hang(); }
        const how = (typeof plan === "function" ? plan(url, asked.length) : plan[asked.length]) ?? "ok";
        asked.push({ at: clock.now, url, cache: o.cache });
        most = Math.max(most, ++open);
        let end = () => { open--; end = () => {}; };
        const stop = (no) => o.signal?.addEventListener("abort", () => { end(); no(Object.assign(new Error("abort"), { name: "AbortError" })); });
        if (how === "dead") return new Promise((_, no) => stop(no));
        if (how === "fail") { end(); return Promise.reject(new TypeError("Failed to fetch")); }
        if (how === 404) { end(); return Promise.resolve({ ok: false, status: 404 }); }
        const gaps = { ok: [0, 100], half: [0, Infinity], slow: Array(20).fill(10000), flow: Array(40).fill(2000) }[how];
        let i = 0;
        const read = () => new Promise((yes, no) => {
          if (i >= gaps.length) { end(); return yes({ done: true }); }
          const gap = gaps[i++];
          if (gap === Infinity) return stop(no);
          clock.setTimeout(() => yes({ done: false, value: new Uint8Array([i]) }), gap);
        });
        return Promise.resolve({ ok: true, status: 200, statusText: "OK", headers: new Map([["content-type", "image/webp"]]), body: { getReader: () => ({ read }) } });
      }
    };
    box.window = box;
    vm.createContext(box);
    vm.runInContext(src + "\nglobalThis.out = { careful, net };", box);
    const get = (url) => { const r = { at: null }; box.out.careful(url).then((res) => { r.res = res; r.at = clock.now; }, (err) => { r.err = err; r.at = clock.now; }); return r; };
    return { clock, asked, warns, probes, get, net: box.out.net, most: () => most };
  };

  let n = net(["ok"]), f = n.get("/a.webp");
  await n.clock.until(1000);
  check("файл: обычный — один запрос, целиком", n.asked.length === 1 && (await f.res.blob()).size === 2 && f.res.headers.get("content-type") === "image/webp");
  await n.clock.until(5000);
  check("файл: после скачивания таймеров нет", n.clock.size === 0 && n.net.busy === 0, `${n.clock.size}`);

  for (const how of ["half", "dead"]) {
    n = net([how]); f = n.get("/a.webp");
    await n.clock.until(14000);
    check(`файл ${how}: 14 с ждём`, n.asked.length === 1);
    await n.clock.until(20000);
    check(`файл ${how}: скачан заново, мимо кэша`, f.res?.status === 200 && n.asked.length === 2 && n.asked[1].cache === "reload", JSON.stringify(n.asked));
  }

  n = net(["slow"]); f = n.get("/a.webp");
  await n.clock.until(250000);
  check("файл: медленный не обрываем", f.at === 200000 && n.asked.length === 1, `${f.at} / ${n.asked.length}`);

  n = net(() => "dead"); f = n.get("/a.webp");
  await n.clock.until(60000);
  check("файл: мёртвый — три попытки и ошибка", f.err && n.asked.length === 3, `${n.asked.length}, ${f.at}`);
  f = n.get("/a.webp");
  await n.clock.until(120000);
  check("файл: мёртвый второй раз — одна попытка", f.err && n.asked.length === 4 && n.net.busy === 0, `${n.asked.length}`);

  n = net((u) => (u.includes("big") ? "flow" : "dead")); f = n.get("/a.webp"); n.get("/big.webp");
  await n.clock.until(78000);
  check("файл: молчит, пока другие идут, — не трогаем", n.asked.length === 2, `${n.asked.length}`);
  await n.clock.until(100000);
  check("файл: другие кончились — качаем заново", n.asked.length === 3, `${n.asked.length}`);

  for (const secs of [40, 60, 300]) {
    n = net(() => "ok", { down: (t) => t < secs * 1000 }); f = n.get("/a.webp");
    await n.clock.until(secs * 1000 + 40000);
    check(`связи нет ${secs} с: файл скачан, когда вернулась`, f.res?.status === 200, `${f.err ?? f.at}`);
  }
  check("проверка связи: не трогает сеанс игрока", n.probes.length && n.probes.every(({ url, o }) => url.endsWith(".svg") && new URL(url).pathname.startsWith("/vtt/") && o.credentials === "omit"), JSON.stringify(n.probes[0]));
  n = net((u, i) => (i < 6 ? "fail" : "ok"), { down: () => false }); f = n.get("/a.webp");
  await n.clock.until(60000);
  check("файл: рвётся при живом сервере — три попытки", f.err && n.asked.length === 3, `${n.asked.length}`);

  n = net([404]); f = n.get("/a.webp");
  await n.clock.until(1000);
  check("файл: 404 отдаём сразу", f.res?.status === 404 && n.asked.length === 1);
  n = net(["fail"]); f = n.get("https://other/a.webp");
  await n.clock.until(1000);
  check("файл: отказ чужого сервера отдаём сразу", f.err && n.asked.length === 1);

  n = net(() => "ok", { cores: 4 });
  const many = Array.from({ length: 30 }, (_, i) => n.get(`/${i}.webp`));
  await n.clock.until(10000);
  check("файлы: разом не больше, чем у Foundry", many.every((x) => x.res) && n.most() <= 4, `${n.most()}`);

  // Страница подвисла на 30 с: таймер сработал один раз, сеть не виновата
  n = net(["half"]); n.get("/a.webp");
  await n.clock.until(3000);
  check("файл: счёт идёт по шагам, а не по часам", n.net.quiet <= 3 && n.asked.length === 1);
}

// 4. ГМ сменил карту, пока игрок грузил прошлую: Foundry отказал — догоняем
{
  const w = makeWorld({ loadMs: { B: 20000, C: 3000 } });
  w.activate("B");
  await w.clock.until(5000);
  w.activate("C");
  await w.clock.until(5100);
  check("отказ: Foundry отклонил переход на C", w.refused.includes("C"));
  check("отказ: на экране название C", w.ELS.sceneName?.textContent === "C");
  await w.clock.until(20500);
  check("отказ: после B экран не ушёл", w.visible());
  await w.clock.until(25000);
  check("отказ: игрок догнал сцену C", w.canvas.scene.id === "C", `на ${w.canvas.scene.id}`);
  check("отказ: экран скрыт", !w.visible());
  check("отказ: C отрисована один раз", w.draws.join() === "B,C", w.draws.join());
}

// 4б. ГМ вернул ту сцену, что ещё грузится, — догонять нечего
{
  const w = makeWorld({ loadMs: { B: 20000, C: 3000 } });
  w.activate("B");
  await w.clock.until(5000);
  w.activate("C");
  await w.clock.until(8000);
  w.activate("B");
  await w.clock.until(21000);
  check("возврат: остался на B", w.canvas.scene.id === "B");
  check("возврат: лишних отрисовок нет", w.draws.join() === "B", w.draws.join());
  check("возврат: экран скрыт", !w.visible());
}

// 5. Щелчок скрывает экран только при долгой загрузке
{
  const w = makeWorld({ loadMs: { B: 40000 } });
  w.activate("B");
  await w.clock.until(10000);
  w.click();
  check("щелчок: до 15 сек не скрывает", w.visible());
  await w.clock.until(16000);
  w.click();
  check("щелчок: при долгой загрузке скрывает", !w.visible());
  await w.clock.until(41000);
  check("щелчок: после загрузки экран не вернулся", !w.visible());
  check("щелчок: сцена B загрузилась", w.canvas.scene.id === "B" && w.canvas.ready);
}

// 6. Таймер прошлого показа не скрывает новый экран раньше minSecs
{
  const w = makeWorld({ loadMs: { B: 500, C: 1000 } });
  w.activate("B");
  await w.clock.until(3000);
  w.activate("C");
  await w.clock.until(6000);
  check("таймеры: экран C держится свои minSecs", w.visible());
  await w.clock.until(8500);
  check("таймеры: экран C скрыт после minSecs", !w.visible());
}

// 7. Картинки качаются по одной и не во время загрузки сцены
{
  const w = makeWorld({ imgMs: 3000, loadMs: { B: 10000 } });
  await w.clock.until(4000);
  check("подгрузка: по одной картинке", w.images.maxActive === 1, `разом ${w.images.maxActive}`);
  w.activate("B");
  await w.clock.until(11000);
  const during = w.images.started.filter(i => i.duringLoad).length;
  check("подгрузка: во время загрузки сцены — не больше одной (сама заставка)", during <= 1, `${during}`);
  await w.clock.until(60000);
  const all = new Set(w.images.started.map(i => i.url));
  check("подгрузка: после загрузки докачаны все", SECTIONS.flatMap(s => s.images).every(u => all.has(u)), [...all].join());
}

// 8. Смена уровня (та же сцена перерисовывается) — экрана нет
{
  const w = makeWorld();
  w.draw(w.scenes.get("A"));
  await w.clock.until(50);
  check("уровень: экран не показан", !w.visible());
  await w.clock.until(2000);
  check("уровень: экран не показан и после", !w.visible());
}

// 9. Активировали уже открытую сцену — экрана нет
{
  const w = makeWorld();
  w.activate("A");
  await w.clock.until(100);
  check("та же сцена: экран не показан", !w.visible());
}

// 10. ГМ поменял секции посреди игры — у игрока экран уже с новыми
{
  const w = makeWorld({ loadMs: { B: 3000 } });
  w.activate("B");
  await w.clock.until(6000);
  await w.game.settings.set("epic-loading-screens", "sections",
    JSON.stringify([{ id: "n1", name: "Новая", images: ["new.webp"], tips: ["свежая запись"], prefix: "Слухи" }]));
  w.activate("C");
  await w.clock.until(7000);
  check("секции: игрок видит новый заголовок без F5", w.ELS.tipPrefix?.textContent === "Слухи", JSON.stringify(w.ELS.tipPrefix?.textContent));
  check("секции: игрок видит новую запись без F5", w.ELS.tipText?.innerHTML === "свежая запись", JSON.stringify(w.ELS.tipText?.innerHTML));
}

// 10а. Минимальное время больше 15 с держится; поздняя картинка прошлого показа не попадает в новый
{
  let w = makeWorld({ minSecs: 25, loadMs: { B: 2000 } });
  w.activate("B");
  await w.clock.until(24000);
  check("минимум 25 с: экран стоит и после 15 с", w.visible());
  await w.clock.until(26000);
  check("минимум 25 с: потом скрыт", !w.visible());

  w = makeWorld({ minSecs: 1, imgMs: 9000, loadMs: { B: 500 } });
  w.activate("B");
  await w.clock.until(30000);
  check("поздняя картинка: на скрытый экран не легла", !w.ELS.bg.style.backgroundImage, w.ELS.bg.style.backgroundImage);

  w = makeWorld({ loadMs: { B: 1000 } });
  w.scenes.get("B").navName = "Трактир";
  w.activate("B");
  await w.clock.until(100);
  check("имя: игрок видит название в навигации", w.ELS.sceneName?.textContent === "Трактир");

  w = makeWorld();
  w.scenes.get("A").active = false;
  w.scenes.get("B").active = true; // стала активной без updateScene
  w.draw(w.scenes.get("C"));
  await w.clock.until(100);
  check("просмотр чужой сцены: экрана нет", !w.visible());
}

// 10б. Секция папки, своя секция сцены и секция по умолчанию
{
  const tipOn = async (w, id, at) => { w.activate(id); await w.clock.until(at); return w.ELS.tipText?.innerHTML; };
  // B лежит в папке F внутри P; секция дана папке P — B берёт её
  let w = makeWorld();
  w.scenes.get("B").folder = { id: "F", folder: { id: "P", folder: null } };
  await w.game.settings.set("epic-loading-screens", "bindings", JSON.stringify({ "folder:P": "s2" }));
  check("папка: сцена берёт секцию родительской папки", (await tipOn(w, "B", 500)) === "t3");
  // своя секция сцены важнее секции папки
  w = makeWorld();
  w.scenes.get("B").folder = { id: "F", folder: null };
  await w.game.settings.set("epic-loading-screens", "bindings", JSON.stringify({ "folder:F": "s2", B: "s1" }));
  check("папка: своя секция сцены важнее", ["t1", "t2"].includes(await tipOn(w, "B", 500)));
  // без своей и без папки — секция по умолчанию, а не первая
  w = makeWorld();
  await w.game.settings.set("epic-loading-screens", "defaultSection", "s2");
  check("по умолчанию: выбранная секция, а не первая", (await tipOn(w, "C", 500)) === "t3");
  // секция папки удалена — сцена падает на секцию по умолчанию
  w = makeWorld();
  w.scenes.get("B").folder = { id: "F", folder: null };
  await w.game.settings.set("epic-loading-screens", "bindings", JSON.stringify({ "folder:F": "gone" }));
  check("папка: удалённая секция → первая", ["t1", "t2"].includes(await tipOn(w, "B", 500)));
}

// 10в. За столом ГМ и трое: картинки и записи у всех одинаковые и меняются одновременно
{
  const five = JSON.stringify([{ id: "x", name: "X", prefix: "",
    images: ["1", "2", "3", "4", "5"].map(n => `${n}.webp`), tips: ["т1", "т2", "т3", "т4", "т5"] }]);
  // Лента показа: что на экране у каждого каждые 100 мс, начиная с активации.
  // act(секунда, миры) — что происходит по ходу
  const table = async (players, { preload = true, seed = 1000, secs = 60, act = () => {}, gm = {} } = {}) => {
    const clock = makeClock(), bus = [];
    const ws = [gm, ...players].map((o, i) => makeWorld({ minSecs: 600, loadMs: { B: 500000 }, ...o, clock, bus, me: i ? `p${i}` : "gm" }));
    for (const w of ws) await w.game.settings.set("epic-loading-screens", "sections", five);
    const t0 = preload ? 60000 : 0;
    await clock.until(t0);
    const options = ws[0].activate("B", seed);
    for (const w of ws.slice(1)) w.activate("B", seed, options);
    const films = ws.map(() => []);
    for (let t = 100; t <= secs * 1000; t += 100) {
      await clock.until(t0 + t);
      if (t % 1000 === 0) act(t / 1000, ws);
      ws.forEach((w, i) => films[i].push({
        pic: w.visible() ? (w.ELS.bgNext.style.backgroundImage || w.ELS.bg.style.backgroundImage || "") : "×",
        tip: w.visible() ? w.ELS.tipText.innerHTML : "×" }));
    }
    return films;
  };
  // Сколько времени (мс) на открытых экранах разные картинки; пустой экран — ещё не картинка
  const apart = (films, key = "pic") => films[0].filter((_, t) => new Set(films.map(f => f[t][key]).filter(v => v && v !== "×")).size > 1).length * 100;
  const kinds = (film, key = "pic") => new Set(film.map(v => v[key]).filter(v => v && v !== "×")).size;

  const a = await table([{}, {}, {}]);
  check("стол: картинки скачаны — листаются вместе", apart(a) <= 900 && a.every(f => kinds(f) === 5), `врозь ${apart(a)} мс, картинок ${a.map(f => kinds(f))}`);
  check("стол: и записи вместе", apart(a, "tip") <= 900 && a.every(f => kinds(f, "tip") === 5), `${apart(a, "tip")} мс`);
  check("стол: в другой раз порядок другой", JSON.stringify(a[0]) !== JSON.stringify((await table([{}], { seed: 1001 }))[0]));

  // Разные каналы: быстрые ждут медленного, никто не листает вперёд
  const slow = await table([{ imgMs: 300 }, { imgMs: 8000 }, { imgMs: 15000 }], { preload: false, secs: 120, gm: { imgMs: 50 } });
  check("стол: разные каналы — картинка одна на всех", apart(slow) <= 1800, `врозь ${apart(slow)} мс`);
  check("стол: разные каналы — картинки всё же меняются", slow.every(f => kinds(f) >= 4), `${slow.map(f => kinds(f))}`);
  check("стол: разные каналы — записи не ждут картинок", slow.every(f => kinds(f, "tip") === 5));

  // Весть о смене сцены дошла позже
  const late = await table([{ late: 1500 }, {}]);
  check("стол: опоздавший листает со всеми", apart(late) <= 900 && kinds(late[1]) === 5, `${apart(late)} мс`);

  // Единственный игрок отозвался только через 20 с: ведущий его дождался
  const deaf = await table([{ late: 20000 }], { gm: { start: "B" }, secs: 80 });
  check("стол: поздний отклик — листается", kinds(deaf[1]) === 5, `${kinds(deaf[1])}`);

  // Страница подвисает, пока рисуется карта: остальные её дожидаются
  const stuck = await table([{}, {}], { act: (t, ws) => { if ([5, 16, 27].includes(t)) ws[2].freeze(9000); } });
  check("стол: подвисшего ждут, картинка одна", apart(stuck) <= 900 && apart(stuck, "tip") <= 900, `${apart(stuck)} и ${apart(stuck, "tip")} мс`);
  check("стол: отвис — листается", kinds(stuck[1]) >= 3, `${kinds(stuck[1])}`);

  // Карту меняют шесть раз подряд: картинка не мелькает и у всех одна
  const many = await table([{}, {}], { act: (t, ws) => { if (t >= 10 && t < 16) { const o = ws[0].activate(t % 2 ? "B" : "C", 5000 + t); for (const w of ws.slice(1)) w.activate(t % 2 ? "B" : "C", 5000 + t, o); } } });
  const swaps = (film, a, b) => film.slice(a * 10, b * 10).filter((v, i, f) => i && v.pic !== f[i - 1].pic).length;
  check("стол: шесть смен карты подряд — картинка стоит", many.every(f => swaps(f, 9, 17) === 0), many.map(f => swaps(f, 9, 17)).join());
  check("стол: и пустого экрана нет", many.every(f => f.slice(90, 170).every(v => v.pic)));
  check("стол: потом листается вместе", apart(many) <= 900 && many.every(f => kinds(f) === 5), `${apart(many)} мс`);

  // Битая картинка у всех: показ идёт дальше
  const bad = await table([{ broken: ["2.webp"] }], { gm: { broken: ["2.webp"] } });
  check("стол: битая картинка не останавливает показ", bad.every(f => kinds(f) === 4) && apart(bad) <= 900, `${bad.map(f => kinds(f))}, ${apart(bad)} мс`);

  // Свёрнутую вкладку не ждут; вернулся — нынешняя картинка, а не чернота
  const tab = await table([{}, {}], { act: (t, ws) => { if (t === 5) ws[1].hideTab(); if (t === 30) ws[1].showTab(); } });
  check("стол: свёрнутую вкладку не ждут", kinds(tab[2].slice(0, 290)) >= 4, `${kinds(tab[2].slice(0, 290))}`);
  check("стол: после возврата та же картинка и не чернота", tab[1].slice(302).every((v, i) => v.pic) && apart(tab.map(f => f.slice(310))) <= 900, `${apart(tab.map(f => f.slice(310)))} мс`);

  // Медленный вышел — остальные листают дальше
  const left = await table([{ imgMs: 1e9 }, {}], { preload: false, act: (t, ws) => { if (t === 20) { ws[1].quit(); ws[0].leave("p1"); } } });
  check("стол: пока один не готов, все на одной картинке", kinds(left[2].slice(0, 190)) === 1, `${kinds(left[2].slice(0, 190))}`);
  check("стол: вышедшего не ждут", kinds(left[2]) >= 4, `${kinds(left[2])}`);

  // У ГМа экран уже закрылся, а игроки ещё грузятся: листает всё равно он
  const alone = await table([{}, {}], { gm: { minSecs: 2, loadMs: { B: 500 } } });
  check("стол: экран ГМа закрылся — у игроков листается", alone[0].at(-1).pic === "×" && kinds(alone[1]) === 5 && apart(alone) <= 900, `${kinds(alone[1])}, ${apart(alone)} мс`);

  // ГМ уже смотрит эту сцену и только теперь её активирует: своего экрана у него нет вовсе
  const ahead = await table([{}, {}], { gm: { start: "B" } });
  check("стол: ГМ уже на этой сцене — у игроков листается", ahead[0].every(v => v.pic === "×") && kinds(ahead[1]) === 5 && apart(ahead) <= 900, `${kinds(ahead[1])}, ${apart(ahead)} мс`);

  // Игрок пропал без «вышел»: его не ждём вечно
  {
    const clock = makeClock(), bus = [];
    const [gm, p1, p2] = ["gm", "p1", "p2"].map((me) => makeWorld({ minSecs: 600, loadMs: { B: 500000 }, clock, bus, me }));
    const opt = gm.activate("B"); p1.activate("B", 1000, opt); p2.activate("B", 1000, opt);
    await clock.until(3000);
    p2.quit();
    const seen = new Set();
    for (let t = 4000; t < 120000; t += 1000) { await clock.until(t); seen.add(p1.ELS._pic?.src); }
    check("молчаливый игрок: у остальных слайды идут", seen.size >= 4, `картинок ${seen.size}`);
  }

  // Игрок закрыл экран: досчитывать за него незачем, таймер ведущего гаснет
  {
    const w = makeWorld({ minSecs: 2, loadMs: { B: 500 } });
    w.activate("B");
    await w.clock.until(90000);
    check("ведущий: экранов нет — останавливается", !w.ELS._onStep && w.clock.size === 0, `таймеров ${w.clock.size}`);
  }
}

// 11. Переводы: одинаковые ключи
{
  const a = Object.keys(ru).sort().join(), b = Object.keys(en).sort().join();
  check("переводы: ключи ru и en совпадают", a === b);
  // Вопросы — через askSure: на кнопках действие, а не «Да» и «Нет»
  const yesNo = readdirSync(root, { recursive: true }).map(String).filter((f) => /^(?!tools|release)\w+[\\/](scripts[\\/])?[\w-]+\.m?js$/.test(f) && readFileSync(join(root, f), "utf8").includes("DialogV2.confirm("));
  check("вопросы: нет кнопок «Да» и «Нет»", !yesNo.length, yesNo.join(", "));
  // Все части на всех языках из манифеста: одни ключи и одни подстановки
  const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v, `${p}${k}.`) : [[`${p}${k}`, String(v)]]));
  const marks = (t) => (t.match(/\{\w+\}/g) ?? []).sort().join();
  const man = JSON.parse(readFileSync(join(root, "module.json"), "utf8")).languages;
  for (const { path } of man.filter((l) => l.lang === "ru")) {
    const base = new Map(flat(JSON.parse(readFileSync(join(root, path), "utf8"))));
    for (const lang of ["en", "es"]) {
      const file = path.replace("ru.json", `${lang}.json`);
      const own = man.some((l) => l.lang === lang && l.path === file) ? new Map(flat(JSON.parse(readFileSync(join(root, file), "utf8")))) : new Map();
      const diff = [...base.keys()].filter((k) => !own.has(k) || marks(own.get(k)) !== marks(base.get(k))).concat([...own.keys()].filter((k) => !base.has(k)));
      check(`переводы: ${file} совпадает с ru`, !diff.length, diff.slice(0, 5).join(", "));
    }
  }
}

// 12. Осмотр предметов (inspect/) — своя логика, общий прогон
{
  const { runInspectTests } = await import("./inspect-selftest.mjs");
  await runInspectTests(check);
}

// 13. Добыча (loot/)
{
  const { runLootTests } = await import("./loot-selftest.mjs");
  await runLootTests(check);
}

// 14. Карточки NPC (npc/)
{
  const { runNpcTests } = await import("./npc-selftest.mjs");
  await runNpcTests(check);
}

// 15. Нарратор (narrator/)
{
  const { runNarratorTests } = await import("./narrator-selftest.mjs");
  await runNarratorTests(check);
}

// 16. Оценки глав (ratings/)
{
  const { runRatingsTests } = await import("./ratings-selftest.mjs");
  await runRatingsTests(check);
}

// 17. Реакции зала (audience/)
{
  const { runAudienceTests } = await import("./audience-selftest.mjs");
  await runAudienceTests(check);
}

console.log(`ELS selftest: ${passed} прошло, ${failures.length} не прошло`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length ? 1 : 0);

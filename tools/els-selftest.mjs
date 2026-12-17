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
    this.children = [...html.matchAll(/<div\s+(id|class)="([^"]+)"/g)]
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
function makeWorld({ minSecs = 5, imgMs = 3000, loadMs = {}, late = 0, broken = [], clock = makeClock(), bus = [], me = "gm", start = "A" } = {}) {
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
  const canvas = { scene: null, ready: false, loading: false };

  // Scene#view: отказ, пока холст грузит прошлую сцену
  async function view(scene) {
    if (canvas.loading) { refused.push(scene.id); return; }
    if (canvas.scene?.id !== scene.id) await draw(scene);
  }

  // Canvas#draw в порядке v14
  async function draw(scene) {
    const wasReady = canvas.ready;
    canvas.ready = false;
    canvas.loading = true;
    if (wasReady) Hooks.callAll("canvasTearDown", canvas, { nextScene: scene });
    canvas.scene = scene;
    draws.push(scene.id);
    await new Promise(r => clock.setTimeout(r, loadMs[scene.id] ?? 1000));
    if (scene.fail) { canvas.loading = false; return; } // «Texture loading failed»
    canvas.ready = true;
    Hooks.call("canvasReady", canvas);
    await Promise.resolve(); // #handleRegionBehaviorViewedEvents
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
      on: (ch, fn) => bus.push({ me, fn }),
      emit: (ch, msg, { recipients } = {}) => {
        for (const c of bus) if (c.me !== me && (!recipients || recipients.includes(c.me))) clock.setTimeout(() => c.fn(structuredClone(msg), me), 40);
      }
    }
  };

  // Вкладка свёрнута: браузер копит requestAnimationFrame и отдаёт всё разом при возврате
  const tab = { hidden: false, held: [] };
  const raf = (cb) => (tab.hidden ? tab.held.push(cb) : clock.setTimeout(cb, 16));

  const sandbox = {
    Hooks, game, canvas, document,
    foundry: { applications: { api: { ApplicationV2: class {} } } },
    ui: { notifications: { info() {}, warn() {} } },
    FilePicker: class {},
    Image: FakeImage,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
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
  canvas.ready = true;
  Hooks.callAll("init");
  Hooks.callAll("setup");
  Hooks.callAll("ready");

  const ELS = sandbox.ELS;
  return {
    clock, canvas, scenes, refused, draws, warns, images, activate, draw, ELS, game,
    visible: () => !!ELS.overlay?.cls.has("els-visible"),
    stalled: () => !!ELS.overlay?.cls.has("els-stalled"),
    hideTab: () => { tab.hidden = true; El.prototype.dispatch.call(document, "visibilitychange"); },
    showTab: () => { tab.hidden = false; tab.held.splice(0).forEach(raf); El.prototype.dispatch.call(document, "visibilitychange"); },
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

// 3. Отрисовка упала: canvasReady не придёт, холст не грузится — сторож скрывает
{
  const w = makeWorld({ loadMs: { B: 2000 } });
  w.scenes.get("B").fail = true;
  w.activate("B");
  await w.clock.until(14000);
  check("сбой: до сторожа экран стоит", w.visible());
  await w.clock.until(15100);
  check("сбой: сторож скрыл экран", !w.visible());
  check("сбой: предупреждение в консоли", w.warns.some(s => s.includes("Fallback")));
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

  // Битая картинка у всех: показ идёт дальше
  const bad = await table([{ broken: ["2.webp"] }], { gm: { broken: ["2.webp"] } });
  check("стол: битая картинка не останавливает показ", bad.every(f => kinds(f) === 4) && apart(bad) <= 900, `${bad.map(f => kinds(f))}, ${apart(bad)} мс`);

  // Свёрнутую вкладку не ждут; вернулся — нынешняя картинка, а не чернота
  const tab = await table([{}, {}], { act: (t, ws) => { if (t === 5) ws[1].hideTab(); if (t === 30) ws[1].showTab(); } });
  check("стол: свёрнутую вкладку не ждут", kinds(tab[2].slice(0, 290)) >= 4, `${kinds(tab[2].slice(0, 290))}`);
  check("стол: после возврата та же картинка и не чернота", tab[1].slice(302).every((v, i) => v.pic) && apart(tab.map(f => f.slice(310))) <= 900, `${apart(tab.map(f => f.slice(310)))} мс`);

  // Медленный вышел — остальные листают дальше
  const left = await table([{ imgMs: 1e9 }, {}], { preload: false, act: (t, ws) => { if (t === 20) ws[0].leave("p1"); } });
  check("стол: пока один не готов, все на одной картинке", kinds(left[2].slice(0, 190)) === 1, `${kinds(left[2].slice(0, 190))}`);
  check("стол: вышедшего не ждут", kinds(left[2]) >= 4, `${kinds(left[2])}`);

  // У ГМа экран уже закрылся, а игроки ещё грузятся: листает всё равно он
  const alone = await table([{}, {}], { gm: { minSecs: 2, loadMs: { B: 500 } } });
  check("стол: экран ГМа закрылся — у игроков листается", alone[0].at(-1).pic === "×" && kinds(alone[1]) === 5 && apart(alone) <= 900, `${kinds(alone[1])}, ${apart(alone)} мс`);

  // ГМ уже смотрит эту сцену и только теперь её активирует: своего экрана у него нет вовсе
  const ahead = await table([{}, {}], { gm: { start: "B" } });
  check("стол: ГМ уже на этой сцене — у игроков листается", ahead[0].every(v => v.pic === "×") && kinds(ahead[1]) === 5 && apart(ahead) <= 900, `${kinds(ahead[1])}, ${apart(ahead)} мс`);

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

console.log(`ELS selftest: ${passed} прошло, ${failures.length} не прошло`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length ? 1 : 0);

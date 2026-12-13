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
  return {
    get now() { return now; },
    setTimeout: (fn, ms = 0, ...a) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, ms || 0), fn, a }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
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
  dispatch(type) { for (const fn of this.listeners[type] ?? []) fn({}); }
}

/* -------------------------------- Мир ------------------------------------ */

const SECTIONS = [
  { id: "s1", name: "Город", images: ["a.webp", "b.webp", "c.webp", "d.webp"], tips: ["t1", "t2"], prefix: "" },
  { id: "s2", name: "Пещера", images: ["e.webp", "f.webp"], tips: ["t3"], prefix: "" }
];

function makeWorld({ minSecs = 5, imgMs = 3000, loadMs = {}, late = 0, broken = [] } = {}) {
  const clock = makeClock();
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
  function activate(id, seed = 1000) {
    for (const s of scenes.values()) s.active = false;
    const s = scenes.get(id);
    s.active = true;
    s._stats = { modifiedTime: seed };
    const options = {};
    Hooks.call("preUpdateScene", s, { active: true }, options, "gm"); // у ГМа, до отправки
    const arrive = () => {
      Hooks.callAll("updateScene", s, { active: true }, options, "gm");
      Promise.resolve().then(() => view(s));
    };
    late ? clock.setTimeout(arrive, late) : arrive();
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
    async decode() { if (broken.includes(this._src)) throw new Error("404"); while (!done.has(this._src)) await new Promise(r => clock.setTimeout(r, 10)); }
  }

  const registry = [];
  const document = {
    body: { appendChild(el) { registry.push(el, ...el.children); } },
    createElement: () => new El(),
    getElementById: (id) => registry.find(e => e.id === id) ?? null,
    querySelector: (sel) => registry.find(e => sel[0] === "#" ? e.id === sel.slice(1) : e.cls.has(sel.slice(1))) ?? null
  };

  const game = {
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
    time: { get serverTime() { return 5e6 + clock.now; } },
    modules: { get: () => undefined },
    user: { isGM: false }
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
    performance: { now: () => clock.now },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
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
  canvas.scene = A;
  canvas.ready = true;
  Hooks.callAll("init");
  Hooks.callAll("ready");

  const ELS = sandbox.ELS;
  return {
    clock, canvas, scenes, refused, draws, warns, images, activate, draw, ELS, game,
    visible: () => !!ELS.overlay?.cls.has("els-visible"),
    stalled: () => !!ELS.overlay?.cls.has("els-stalled"),
    hideTab: () => { tab.hidden = true; },
    showTab: () => { tab.hidden = false; tab.held.splice(0).forEach(raf); },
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

// 10в. Картинки и записи: у всех одинаковые и меняются одновременно
{
  const five = JSON.stringify([{ id: "x", name: "X", prefix: "",
    images: ["1", "2", "3", "4", "5"].map(n => `${n}.webp`), tips: ["т1", "т2", "т3", "т4", "т5"] }]);
  // Лента показа: что на экране каждые 100 мс, начиная с активации
  const film = async (opts, { preload = true, seed = 1000, secs = 40 } = {}) => {
    const w = makeWorld({ minSecs: 60, loadMs: { B: 50000 }, ...opts });
    await w.game.settings.set("epic-loading-screens", "sections", five);
    const t0 = preload ? 60000 : 0;
    await w.clock.until(t0);
    w.activate("B", seed);
    const out = [];
    for (let t = 100; t <= secs * 1000; t += 100) {
      await w.clock.until(t0 + t);
      const bg = w.ELS.bgNext.style.backgroundImage || w.ELS.bg.style.backgroundImage || "";
      out.push(`${bg}|${w.ELS.tipText.innerHTML}`);
    }
    return out;
  };
  const turns = (f) => f.flatMap((v, i) => (i && v.split("|")[0] !== f[i - 1].split("|")[0] ? [(i + 1) * 100] : []));
  const a = await film(), b = await film({ imgMs: 900 }), c = await film({ late: 1500 });
  check("вместе: лента совпадает", a.join() === b.join());
  check("вместе: за 35 с показаны все картинки", new Set(a.map(v => v.split("|")[0]).filter(Boolean)).size === 5);
  check("вместе: и все записи", new Set(a.map(v => v.split("|")[1]).filter(Boolean)).size === 5);
  // Весть дошла на полторы секунды позже: со второго слайда всё вровень
  check("вместе: опоздавший меняет слайды тогда же", a.slice(80).join() === c.slice(80).join(), `${turns(a)} / ${turns(c)}`);
  const other = await film({}, { seed: 1001 });
  check("вместе: в другой раз порядок другой", a.join() !== other.join());
  // Картинки не скачаны: запись всё равно вовремя, чужая картинка не подставляется
  const slow = await film({ imgMs: 2000 }, { preload: false });
  check("вместе: без скачанных картинок записи те же", slow.every((v, i) => v.split("|")[1] === a[i].split("|")[1]));
  check("вместе: без скачанных картинок — та же картинка или прежняя", slow.slice(30).every((v, i) => v.split("|")[0] === a[i + 30].split("|")[0]), `${turns(slow)}`);
  // Канал настолько медленный, что картинка не успевает за слайд, — экран не остаётся пустым
  const snail = await film({ imgMs: 9000 }, { preload: false });
  check("вместе: на медленном канале экран не пустой", !!snail.at(-1).split("|")[0]);
  // Игрок свернул вкладку на три смены и вернулся: на экране нынешняя картинка, а не чернота
  {
    const w = makeWorld({ minSecs: 60, loadMs: { B: 50000 } });
    await w.game.settings.set("epic-loading-screens", "sections", five);
    await w.clock.until(60000);
    w.activate("B");
    await w.clock.until(65000);
    w.hideTab();
    await w.clock.until(86000);
    w.showTab();
    const seen = [];
    for (let t = 86100; t <= 87800; t += 100) { await w.clock.until(t); seen.push(w.ELS.bgNext.style.backgroundImage || w.ELS.bg.style.backgroundImage); }
    check("вкладка: после возврата нет чёрного экрана", seen.every(Boolean), JSON.stringify(seen));
    check("вкладка: картинка та же, что у всех", seen.at(-1) === a[277].split("|")[0], `${seen.at(-1)} / ${a[277]}`);
  }
  // Нескачанная картинка опоздала, а на экране уже следующая, скачанная: вторую не показываем дважды
  {
    const twice = [];
    for (let seed = 1; seed <= 12; seed++) {
      const w = makeWorld({ minSecs: 60, imgMs: 9000, loadMs: { B: 50000 } });
      await w.game.settings.set("epic-loading-screens", "sections", five);
      await w.clock.until(20000); // скачаны две из пяти
      const fades = [], orig = w.ELS._crossfade, set = w.ELS._setBg;
      w.ELS._crossfade = function (src, ...rest) { fades.push(src); return orig.call(this, src, ...rest); };
      w.ELS._setBg = function (src, ...rest) { fades.push(src); return set.call(this, src, ...rest); };
      w.activate("B", seed);
      await w.clock.until(60000);
      if (fades.some((v, i) => v === fades[i - 1])) twice.push(`${seed}: ${fades}`);
    }
    check("вместе: одна картинка не всплывает дважды подряд", !twice.length, twice.join(" / "));
  }
  // Битая картинка не останавливает показ
  const bad = await film({ broken: ["2.webp"] });
  check("вместе: битая картинка не ломает остальные", new Set(bad.map(v => v.split("|")[0]).filter(Boolean)).size === 4);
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

console.log(`ELS selftest: ${passed} прошло, ${failures.length} не прошло`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length ? 1 : 0);

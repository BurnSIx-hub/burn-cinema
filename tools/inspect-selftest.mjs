/**
 * 🔥 Осмотр предметов — самопроверка логики без Foundry.
 *
 * Запуск отдельно:  node tools/inspect-selftest.mjs
 * Её же зовёт tools/els-selftest.mjs, так что общий прогон модуля один.
 * Проверяются: приведение данных (формат для Картографа), память осмотра,
 * итог проверки, адресаты, геометрия зоны, раскладка плашки, переводы
 * и что файлы из module.json существуют.
 */

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const SCRIPTS = ["main", "manager", "zones", "pick", "plaque", "targets", "logic", "store", "migrate", "pictures", "glint", "finds", "journal-store", "journal", "ink-worker"].map((n) => `inspect/scripts/${n}.mjs`);

export async function runInspectTests(check) {
  const L = await import(pathToFileURL(join(root, "inspect/scripts/logic.mjs")).href);
  const { normalizeSystem, memoryKey, planInspection, resolveCheck, composeView, stateFor, statesOf, secretFor,
    rememberedOf, memoryUpdate, toModel, fromModel, targetsFor, isBlank, stripAround,
    distToPolygons, pxToUnits, inRange, placePlaque, DEFAULTS, BEHAVIOR_TYPE, OUTCOME } = L;

  // Формат
  check("осмотр: тип поведения burn-cinema.inspect", BEHAVIOR_TYPE === "burn-cinema.inspect");
  const n0 = normalizeSystem({});
  check("осмотр: пустой system → значения по умолчанию", JSON.stringify(n0) === JSON.stringify({ ...DEFAULTS }), JSON.stringify(n0));
  const n1 = normalizeSystem({ checkMode: "weird", visibility: "x", repeat: 5, dc: "15", range: -3, duration: "abc", title: "  Кровать " });
  check("осмотр: мусорные значения чинятся", n1.checkMode === "none" && n1.visibility === "self" && n1.repeat === "remember"
    && n1.dc === 15 && n1.range === 0 && n1.duration === 0 && n1.title === "Кровать", JSON.stringify(n1));
  check("осмотр: normalizeSystem(null) не падает", normalizeSystem(null).title === "");

  // Тексты не живут в регионе (1.3.1)
  const leaky = normalizeSystem({ text: "секрет", textFail: "провал", gmNote: "заметка", title: "Кровать" });
  check("осмотр: normalizeSystem выбрасывает тексты", !("text" in leaky) && !("textFail" in leaky) && !("gmNote" in leaky)
    && !JSON.stringify(leaky).includes("секрет"), JSON.stringify(leaky));
  check("осмотр: в DEFAULTS нет текстов", !L.SECRET_FIELDS.some((f) => f in DEFAULTS));
  check("осмотр: textKey проверяется", normalizeSystem({ textKey: "abc" }).textKey === ""
    && normalizeSystem({ textKey: "0123456789abcdef" }).textKey === "0123456789abcdef"
    && normalizeSystem({ textKey: "../../etc" }).textKey === "");
  const k1 = L.newTextKey(), k2 = L.newTextKey();
  check("осмотр: новые ключи текстов разные и допустимые", k1 !== k2 && L.isTextKey(k1) && k1.length === 16);
  const wf = L.newWorldFileName("beftest");
  check("осмотр: имя файла мира — префикс и 128 бит", /^world-beftest-[0-9a-f]{32}\.json$/.test(wf), wf);
  check("осмотр: hasSecret", L.hasSecret({ text: " x " }) && !L.hasSecret({ text: "  " }) && !L.hasSecret(null));

  // Хранилище
  const KA = "aaaaaaaaaaaaaaaa", KB = "bbbbbbbbbbbbbbbb";
  check("осмотр: мусорный файл — пусто", Object.keys(L.parseStoreFile("{oops")).length === 0
    && Object.keys(L.parseStoreFile({ zones: { "bad key": { text: "x" } } })).length === 0);
  const merged = L.mergeStore([
    { name: `world-beftest-${"1".repeat(32)}.json`, data: { zones: { [KA]: { text: "мир" } } } },
    { name: "kartograf-zzz.json", data: JSON.stringify({ zones: { [KA]: { text: "картограф" }, [KB]: { text: "только картограф" } } }) },
    { name: `world-other-${"2".repeat(32)}.json`, data: { zones: { [KB]: { text: "чужой мир" } } } }
  ], "beftest");
  check("осмотр: файл мира главнее выгрузки", merged.zones[KA].text === "мир", JSON.stringify(merged.zones[KA]));
  check("осмотр: выгрузка Картографа читается", !!merged.zones[KB]);
  check("осмотр: главный файл мира найден", merged.mainFile === `world-beftest-${"1".repeat(32)}.json`, merged.mainFile);
  // Правленое в Foundry главнее выгрузки, остальное выгрузка обновляет
  const worldFile = `world-w-${"3".repeat(32)}.json`;
  const ed = L.mergeStore([
    { name: worldFile, data: { zones: { [KA]: { text: "ГМ" }, [KB]: { text: "копия" } }, edited: [KA] } },
    { name: "kartograf-1.json", data: { zones: { [KA]: { text: "к1" }, [KB]: { text: "новое" } } } }
  ], "w");
  check("осмотр: правка ГМа главнее, прочее берётся из свежей выгрузки", ed.zones[KA].text === "ГМ" && ed.zones[KB].text === "новое" && ed.kept.size === 2);
  check("осмотр: файл мира «w-2» не принимается за файл мира «w»", !L.isWorldFile(`world-w-2-${"3".repeat(32)}.json`, "w") && L.isWorldFile(worldFile, "w"));
  const built = L.buildStoreFile({ [KA]: { text: "a", junk: 1 }, [KB]: { text: "b" } }, new Set([KA]));
  check("осмотр: в файл мира идут только заданные ключи", Object.keys(built.zones).join() === KA && !("junk" in built.zones[KA]));

  // Перевод зон 1.3.0
  const { findLegacy } = await import(pathToFileURL(join(root, "inspect/scripts/migrate.mjs")).href);
  const legacy = findLegacy([{ _id: "S", regions: [{ _id: "R", behaviors: [
    { _id: "B1", type: BEHAVIOR_TYPE, system: { text: "<p>старое</p>", title: "Кровать" } },
    { _id: "B2", type: BEHAVIOR_TYPE, system: { textKey: KA, title: "новое" } },
    { _id: "B3", type: "teleportToken", system: { text: "чужое" } }
  ] }] }]);
  check("осмотр: перевод находит только старые зоны осмотра", legacy.length === 1 && legacy[0].behaviorId === "B1", JSON.stringify(legacy));

  // Ключ памяти без точек (точка ломает путь флага)
  const k = [memoryKey({ actorId: "A1" }), memoryKey({ tokenId: "T1" }), memoryKey({ userId: "U1" }), memoryKey()];
  check("осмотр: ключи памяти", k.join() === "a_A1,t_T1,u_U1,u_x", k.join());
  check("осмотр: в ключах нет точек", k.every((s) => !s.includes(".")));

  // Зона старого вида: одна проверка в checkMode, skill и dc
  const main = (sys) => stateFor(sys);
  const plan = (sys, seen) => planInspection(sys, main(sys), seen);
  const roll = { checkMode: "roll", skill: "inv", dc: 12 };
  check("осмотр: первый раз с броском — бросок сразу", plan(roll, null).roll?.id === L.OLD_CHECK && plan(roll, null).roll.skill === "inv");
  check("осмотр: «запомнить» — повтор без броска", (() => {
    const p = plan({ ...roll, repeat: "remember" }, { o: "fail" });
    return p.allowed && !p.roll && rememberedOf(roll, main(roll), { o: "fail" })[L.OLD_CHECK] === "fail";
  })());
  check("осмотр: «каждый раз» — снова бросок", !!plan({ ...roll, repeat: "always" }, { o: "fail" }).roll);
  check("осмотр: «один раз» — повтор запрещён", plan({ ...roll, repeat: "once" }, { o: "success" }).allowed === false);
  check("осмотр: «один раз», первый осмотр разрешён", plan({ repeat: "once" }, null).allowed === true);
  check("осмотр: «один раз» без проверки — повтор запрещён", plan({ repeat: "once" }, { o: "plain" }).allowed === false);
  check("осмотр: без проверки — броска нет", plan({}, null).roll === null);
  check("осмотр: пассивная — броска нет", plan({ checkMode: "passive" }, null).roll === null);
  const oldSec = { text: "<p>вижу</p>", textFail: "нет" };
  check("осмотр: тексты старой зоны с проверкой — успех и провал", (() => {
    const t = secretFor(roll, oldSec);
    return t.text === "" && t.checks[L.OLD_CHECK].ok === oldSec.text && t.checks[L.OLD_CHECK].fail === "нет";
  })());
  check("осмотр: текст старой зоны без проверки — «Видно сразу»", secretFor({}, oldSec).text === oldSec.text);

  // Итог проверки
  check("осмотр: бросок = СЛ — успех", resolveCheck({ dc: 12 }, 12) === OUTCOME.SUCCESS);
  check("осмотр: бросок < СЛ — провал", resolveCheck({ dc: 12 }, 11) === OUTCOME.FAIL);
  check("осмотр: значения нет — провал", [null, undefined, "", "abc"].every((v) => resolveCheck({ dc: 0 }, v) === OUTCOME.FAIL));

  // Несколько состояний и проверок
  const ck = (id, more = {}) => ({ id, act: "look", skill: "inv", mode: "roll", dc: 10, ...more });
  const door = {
    target: { kind: "door", walls: ["W1", "W1", 5] }, states: [
      { id: "open", intro: true, checks: [ck("b1", { act: "listen" })] },
      { id: "main", intro: true, checks: [ck("a1"), ck("a1"), ck("a2", { act: "listen" }), ck("a.3")] },
      { id: "чужое", intro: true, checks: [] }]
  };
  const nd = normalizeSystem(door);
  check("осмотр: состояния по порядку, лишние и повторные проверки выброшены", nd.states.map((x) => `${x.id}:${x.checks.map((c) => c.id)}`).join(" ") === "main:a1,a2 open:b1"
    && nd.target.walls.join() === "W1", JSON.stringify(nd));
  check("осмотр: запертая дверь без своего текста — как закрытая", stateFor(door, "locked").id === "main");
  check("осмотр: у открытой двери не прислушиваются", stateFor(door, "open").checks.length === 0);
  check("осмотр: у открытой двери не прислушиваются и по главному тексту", (() => {
    const only = { target: { kind: "door" }, states: [{ id: "main", intro: false, checks: [ck("a2", { act: "listen" })] }] };
    return stateFor(only, "open") === null && stateFor(only, "main").checks.length === 1;
  })());
  const tok = { target: { kind: "token" }, states: [{ id: "main", intro: true, checks: [] }] };
  check("осмотр: живой токен без текста — осматривать нечего", stateFor(tok, "alive") === null && planInspection(tok, null, null).allowed === false);
  check("осмотр: токен совсем без текстов не осматривают и мёртвым", stateFor({ target: { kind: "token" } }, "main") === null);
  check("осмотр: «прислушаться» — только кнопкой", (() => {
    const z = { states: [{ id: "main", intro: false, checks: [ck("a2", { act: "listen" })] }] };
    return plan(z, null).roll === null && composeView(main(z), { text: "", checks: {} }).pending.length === 1;
  })());

  // Память по состояниям
  const two = { repeat: "once", states: [{ id: "main", intro: true, checks: [ck("a1"), ck("a2")] }] };
  const mem = (st, o) => Object.entries(memoryUpdate(st, o)).reduce((acc, [path, v]) => {
    const [a, b] = path.split("."); (acc[a] ??= {})[b] = v; return acc;
  }, {});
  check("осмотр: «один раз» ждёт, пока бросят все проверки", plan(two, mem("main", { a1: "fail" })).allowed
    && !plan(two, mem("main", { a1: "fail", a2: "success" })).allowed);
  check("осмотр: память одного состояния не гасит другое", planInspection({ ...door, repeat: "once" }, stateFor(door, "open"), mem("main", { a1: "success", a2: "fail" })).allowed);
  check("осмотр: в путях памяти нет лишних точек", Object.keys(memoryUpdate("main", { a1: "fail" })).every((k2) => k2.split(".").length === 2));

  // Плашка
  const texts = { text: "<p>Дверь</p>", checks: { a1: { ok: "нашёл", fail: "" }, a2: { ok: "шаги", fail: "тихо" } } };
  const st2 = main(two);
  check("осмотр: до бросков — «Видно сразу» и обе кнопки", (() => {
    const v = composeView(st2, texts, {});
    return v.parts.map((x) => x.id).join() === "intro" && v.pending.map((x) => x.id).join() === "a1,a2";
  })());
  check("осмотр: итог встаёт под «Видно сразу», кнопка гаснет", (() => {
    const v = composeView(st2, texts, { a1: "success" });
    return v.parts.map((x) => x.html).join("|") === "<p>Дверь</p>|нашёл" && v.pending.map((x) => x.id).join() === "a2";
  })());
  check("осмотр: до броска тексты проверок в плашку не попадают", !JSON.stringify(composeView(st2, texts, {})).match(/нашёл|шаги|тихо/));
  const pas = { id: "main", intro: true, checks: [ck("p1", { mode: "passive" })] };
  check("осмотр: о провале пассивной проверки без текста молчим", composeView(pas, { text: "<p>Стол</p>", checks: { p1: { ok: "x", fail: "" } } }, { p1: "fail" }).parts.map((x) => x.id).join() === "intro");
  check("осмотр: пассивная проверка — без кнопки", composeView(pas, { text: "", checks: {} }, {}).pending.length === 0);
  check("осмотр: совсем пустая зона — запасной текст, а не пустая плашка", composeView({ id: "main", intro: false, checks: [] }, { text: "", checks: {} }).parts.length === 1);
  check("осмотр: пустая разметка — пусто, картинка — нет", isBlank("<p> &nbsp;<br></p>") && isBlank(null) && !isBlank('<p><img src="a.webp"></p>') && !isBlank("<p>а</p>"));

  // Правка в окне: туда и обратно без потерь
  const key16 = "cccccccccccccccc";
  const back = (sys, sec) => { const m = toModel(sys, sec); const r = fromModel(m, key16); return [m, toModel(r.system, r.secret), r]; };
  for (const [name, sys, sec] of [
    ["старая с проверкой", { ...roll, title: "Кровать", range: 5, repeat: "once" }, { ...oldSec, gmNote: "тс" }],
    ["старая без проверки", { title: "Стол" }, { text: "<p>Стол</p>" }],
    ["пустая", {}, {}],
    ["дверь", door, { states: { main: { text: "a", checks: { a1: { ok: "1", fail: "2" } } }, open: { text: "b" } } }],
    ["стена с тайной дверью", { target: { kind: "wall", walls: ["W"] }, states: [{ id: "main", checks: [ck("a1")] }] },
      { states: { main: { text: "", reveal: true, checks: { a1: { ok: "щель", fail: "" } } } } }]
  ]) {
    const [m1, m2, r] = back(sys, sec);
    check(`осмотр: окно не теряет данные — ${name}`, JSON.stringify(m1) === JSON.stringify(m2), `${JSON.stringify(m1)} → ${JSON.stringify(m2)}`);
    check(`осмотр: тексты не уходят в публичную часть — ${name}`, !("text" in r.system) && !JSON.stringify(r.system.states).match(/"(ok|fail|text|reveal)"/));
  }
  const oldForm = back(roll, oldSec)[2];
  check("осмотр: поля старого вида остаются для Картографа", oldForm.system.checkMode === "roll" && oldForm.system.skill === "inv" && oldForm.system.dc === 12
    && oldForm.secret.text === oldSec.text && oldForm.secret.textFail === "нет", JSON.stringify(oldForm));
  check("осмотр: итог старой памяти действует и после правки в окне", (() => {
    const seen = { o: "fail" }, st = statesOf(oldForm.system)[0];
    return rememberedOf(oldForm.system, st, seen)[st.checks[0].id] === "fail";
  })());
  check("осмотр: файл текстов хранит состояния", (() => {
    const sec = { states: { main: { text: "a", reveal: true, checks: { a1: { ok: "1", fail: "2", junk: 1 } } }, "a.b": { text: "x" } } };
    const z = L.parseStoreFile(JSON.stringify(L.buildStoreFile({ [KA]: sec }, new Set([KA]))))[KA];
    return JSON.stringify(z.states) === '{"main":{"text":"a","reveal":true,"checks":{"a1":{"ok":"1","fail":"2"}}}}';
  })());

  // Адресаты
  const t1 = targetsFor({ visibility: "self" }, "U1", ["U1", "U2"]);
  check("осмотр: «лично» — только кликнувший", t1.users.join() === "U1" && !t1.chat);
  const t2 = targetsFor({ visibility: "all" }, "U1", ["U2", "U3"]);
  check("осмотр: «всем» — все игроки и кликнувший", t2.users.sort().join() === "U1,U2,U3" && !t2.chat);
  const t3 = targetsFor({ visibility: "chat" }, "U1", ["U2"]);
  check("осмотр: «чат» — кликнувший + чат", t3.users.join() === "U1" && t3.chat);

  // Геометрия
  const sq = [{ points: [0, 0, 100, 0, 100, 100, 0, 100] }];
  check("осмотр: точка внутри — 0", distToPolygons(50, 50, sq) === 0);
  check("осмотр: точка справа — 50 px", Math.abs(distToPolygons(150, 50, sq) - 50) < 1e-9);
  check("осмотр: угол — по диагонали", Math.abs(distToPolygons(103, 104, sq) - 5) < 1e-9);
  check("осмотр: дыра вырезает точку", distToPolygons(50, 50, [...sq, { points: [40, 40, 60, 40, 60, 60, 40, 60], isPositive: false }]) > 0);
  const strip = [{ points: stripAround([0, 0, 100, 0], 20) }];
  check("осмотр: полоса вдоль стены", distToPolygons(50, 19, strip) === 0 && Math.abs(distToPolygons(50, 30, strip) - 10) < 1e-9 && distToPolygons(120, 0, strip) === 20);
  check("осмотр: стена нулевой длины не ломает форму", stripAround([5, 5, 5, 5], 20).every(Number.isFinite));
  check("осмотр: px → футы", pxToUnits(200, 100, 5) === 10);
  check("осмотр: дистанция 0 — без предела", inRange({ range: 0 }, 9999));
  check("осмотр: дистанция 10 — 10 можно, 10.5 нельзя", inRange({ range: 10 }, 10) && !inRange({ range: 10 }, 10.5));

  // Раскладка плашки
  const pp = placePlaque({ anchorTop: { x: 500, y: 400 }, anchorBottom: { x: 500, y: 500 }, viewW: 1000, viewH: 800, w: 200, h: 100 });
  check("осмотр: плашка над зоной по центру", pp.left === 400 && pp.top === 286 && !pp.below, JSON.stringify(pp));
  const pt = placePlaque({ anchorTop: { x: 500, y: 40 }, anchorBottom: { x: 500, y: 120 }, viewW: 1000, viewH: 800, w: 200, h: 100 });
  check("осмотр: у верхнего края — под зоной", pt.below && pt.top === 134, JSON.stringify(pt));
  const pe = placePlaque({ anchorTop: { x: 990, y: 400 }, anchorBottom: { x: 990, y: 450 }, viewW: 1000, viewH: 800, w: 200, h: 100 });
  check("осмотр: у правого края — не вылезает", pe.left === 792, JSON.stringify(pe));

  // Переводы
  const ru = JSON.parse(readFileSync(join(root, "inspect/lang/ru.json"), "utf8"));
  const en = JSON.parse(readFileSync(join(root, "inspect/lang/en.json"), "utf8"));
  const flat = (o, p = "") => Object.entries(o).flatMap(([k2, v]) => (v && typeof v === "object" ? flat(v, `${p}${k2}.`) : [`${p}${k2}`]));
  const fr = flat(ru).sort().join(), fe = flat(en).sort().join();
  check("осмотр: переводы ru и en совпадают", fr === fe);
  const used = new Set();
  for (const f of SCRIPTS) {
    const src = readFileSync(join(root, f), "utf8");
    const own = f.endsWith("/journal.mjs") ? "Journal." : ""; // у книги свой раздел переводов
    for (const m of src.matchAll(/\bLF?\("([A-Za-z.]+)"/g)) used.add(`BURNINSPECT.${own}${m[1]}`);
    for (const m of src.matchAll(/"BURNINSPECT\.([A-Za-z.]+)"/g)) if (!/Behavior$/.test(m[1])) used.add(`BURNINSPECT.${m[1]}`);
  }
  const have = new Set(flat(ru));
  const missing = [...used].filter((k2) => !have.has(k2));
  check("осмотр: все ключи из кода есть в ru.json", missing.length === 0, missing.join(", "));
  for (const f of Object.keys(DEFAULTS)) {
    check(`осмотр: у поля ${f} есть подпись`, have.has(`BURNINSPECT.Behavior.FIELDS.${f}.label`));
  }
  for (const en2 of ["Check", "Visibility", "Repeat"]) {
    const vals = Object.values(L[en2.toUpperCase()]);
    check(`осмотр: подписи вариантов ${en2}`, vals.every((v) => have.has(`BURNINSPECT.${en2}.${v}`)));
  }
  for (const [group, keys] of Object.entries({
    Tool: ["tile", "point", "wall", "door", "token"], Pick: ["tile", "point", "wall", "door", "token"], PickNone: ["tile", "wall", "door", "token"],
    Kind: ["thing", "wall", "door", "token"], Mode: ["first", "success", "fail"],
    SeesWho: Object.values(L.VISIBILITY), AgainHow: Object.values(L.REPEAT),
    "State.token": L.STATES.token, "State.door": L.STATES.door, "State.wall": L.STATES.wall
  })) check(`осмотр: подписи ${group}`, keys.every((k2) => have.has(`BURNINSPECT.${group}.${k2}`)));
  check("осмотр: подпись типа поведения", !!ru.TYPES?.RegionBehavior?.["burn-cinema"]?.inspect);

  // Манифест
  const man = JSON.parse(readFileSync(join(root, "module.json"), "utf8"));
  check("осмотр: тип объявлен в documentTypes", !!man.documentTypes?.RegionBehavior?.inspect);
  const files = [...man.esmodules, ...man.styles, ...man.languages.map((l) => l.path)];
  const absent = files.filter((f) => !existsSync(join(root, f)));
  check("осмотр: все файлы манифеста на месте", absent.length === 0, absent.join(", "));
  check("осмотр: скрипт осмотра в манифесте", man.esmodules.includes("inspect/scripts/main.mjs"));
  check("осмотр: картинка лупы на месте", existsSync(join(root, "inspect/assets/magnifier.svg")));

  // Утечки: показ и запрос уходят только адресатам, заметка ГМа не идёт в чат
  const mainSrc = readFileSync(join(root, "inspect/scripts/main.mjs"), "utf8");
  check("осмотр: «показать всем» из окна идёт через main.mjs", !SCRIPTS.some((f) => !/(main|store|glint|journal)\.mjs$/.test(f) && /socket\.emit/.test(readFileSync(join(root, f), "utf8"))));
  const emits = [...mainSrc.matchAll(/game\.socket\.emit\(SOCKET,[^;]*;/g)].map((m) => m[0]);
  check("осмотр: каждый emit с recipients", emits.length >= 3 && emits.every((e) => e.includes("recipients")), emits.filter((e) => !e.includes("recipients")).join(" | "));
  const chatBlocks = [...mainSrc.matchAll(/ChatMessage\.create\(\{[\s\S]*?\}\);/g)].map((m) => m[0]);
  check("осмотр: заметка ГМа не попадает в чат", chatBlocks.length > 0 && chatBlocks.every((c) => !/gmNote/.test(c)));
  const storeSrc = readFileSync(join(root, "inspect/scripts/store.mjs"), "utf8");
  check("осмотр: хранилище пишет только ГМ", /if \(!game\.user\.isGM\) throw/.test(storeSrc) && /if \(!game\.user\.isGM\) return state/.test(storeSrc));

  // Открытый API для внешних холстов (inspect/API.md)
  check("осмотр: apiVersion 1", /apiVersion: 1,/.test(mainSrc));
  for (const m of ["zoneAt", "zoneOf", "inspectZone", "hover", "setAnchor", "reposition", "closePlaque"]) {
    check(`осмотр: API ${m}`, new RegExp(`\\b${m}: `).test(mainSrc));
  }
  check("осмотр: хук burnCinema.inspectHover", /Hooks\.callAll\("burnCinema\.inspectHover"/.test(mainSrc));
  check("осмотр: якорь далеко за экраном прячет, а не прижимает плашку", /far\(a\.top\) && far\(a\.bottom\) \? null : a/.test(mainSrc));
  check("осмотр: при внешнем якоре 2D-подсветка не рисуется", /if \(!z \|\| ui_\.anchorFn\) return;/.test(mainSrc));
  const css = readFileSync(join(root, "inspect/styles/inspect.css"), "utf8");
  check("осмотр: лупа работает не только на #board", /^\.burn-inspect-cursor \{/m.test(css));
  const apiDoc = readFileSync(join(root, "inspect/API.md"), "utf8");
  check("осмотр: API.md описывает все методы", ["zoneAt", "zoneOf", "inspectZone", "hover", "setAnchor", "reposition", "closePlaque", "apiVersion"].every((m) => apiDoc.includes(m)));

  // Блик: порог живёт в файле ГМа, в регион не попадает
  const gm0 = toModel({}, null);
  check("осмотр: блик по умолчанию выключен, числа готовы", gm0.glint.on === false && gm0.glint.dc === 14 && gm0.glint.range === 15, JSON.stringify(gm0.glint));
  gm0.glint = { on: true, dc: "17", range: 30 };
  const gSaved = fromModel(gm0, "0123456789abcdef");
  check("осмотр: блик уходит в тайну, а не в регион", gSaved.secret.glint.dc === 17 && gSaved.secret.glint.range === 30 && !/glint/i.test(JSON.stringify(gSaved.system)), JSON.stringify(gSaved));
  check("осмотр: блик читается обратно", toModel(gSaved.system, gSaved.secret).glint.on === true);
  gm0.glint.on = false;
  check("осмотр: выключенный блик не хранится", !("glint" in fromModel(gm0, "0123456789abcdef").secret));
  check("осмотр: мусор в блике чинится", L.normalizeSecret({ glint: { dc: 900, range: "x" } }).glint.dc === 40 && L.normalizeSecret({ glint: { dc: 900, range: "x" } }).glint.range === 15
    && !("glint" in L.normalizeSecret({ glint: 5 })));
  const box1 = [{ points: [100, 100, 200, 100, 200, 200, 100, 200], isPositive: true }];
  check("осмотр: путь мимо зоны меряется весь, а не по концам", L.pathDistance([{ x: 150, y: 0 }, { x: 1000, y: 0 }], box1, 10) === 100 && L.pathDistance([{ x: -800, y: 150 }, { x: 1000, y: 150 }], box1, 10) === 0);
  check("осмотр: путь из одной точки", L.pathDistance([{ x: 300, y: 150 }], box1) === 100 && L.pathDistance([], box1) === Infinity);

  // Дневник находок
  const F = await import(pathToFileURL(join(root, "inspect/scripts/finds.mjs")).href);
  const chk = { id: "a1", act: "look", skill: "inv" };
  const seen = F.findParts("main", [{ id: "intro", html: "Ящик" }, { id: "a1", html: "Тайник", check: chk, outcome: OUTCOME.SUCCESS }, { id: "a2", html: "<p></p>", check: chk, outcome: OUTCOME.FAILURE }]);
  check("дневник: части находки, пустой провал не пишем", seen.length === 2 && seen[0].k === "main.intro" && !seen[0].check && seen[1].check.ok === true, JSON.stringify(seen));
  check("дневник: показал Мастер — без подписи броска", !F.findParts("main", [{ id: "a1", html: "Тайник", check: chk, outcome: OUTCOME.SUCCESS }], undefined, true)[0].check);
  const find = (parts, o = {}) => ({ id: "s.b", sceneId: "s", scene: "Погреб", title: "Ящик", t: 1, sketch: null, parts, ...o });
  const part = (k, html, ok) => ({ k, html, ...(ok === undefined ? {} : { check: { act: "look", skill: "inv", ok } }) });
  const j1 = F.mergeFind([], find([part("main.intro", "Ящик")]));
  check("дневник: первая запись", j1.length === 1);
  check("дневник: то же самое второй раз не пишем", F.mergeFind(j1, find([part("main.intro", "Ящик")], { t: 9 })) === null && F.mergeFind(j1, find([])) === null);
  const j2 = F.mergeFind(j1, find([part("main.intro", "Ящик"), part("main.a1", "Тайник", true)], { t: 9 }));
  check("дневник: новое дописано, день прежний, старый список цел", j2[0].parts.length === 2 && j2[0].t === 1 && j1[0].parts.length === 1);
  check("дневник: удачу провалом не затирает", F.mergeFind(j2, find([part("main.a1", "Пусто", false)])) === null);
  const j3 = F.mergeFind([find([part("main.a1", "Пусто", false)])], find([part("main.a1", "Тайник", true)]));
  check("дневник: провал сменяется удачей", j3[0].parts.length === 1 && j3[0].parts[0].check.ok === true);
  check("дневник: новое имя предмета подхватывает", F.mergeFind(j1, find([part("main.intro", "Ящик")], { title: "Сундук" }))[0].title === "Сундук");
  check("дневник: мусорный файл — пусто", F.parseJournal("{oops").length === 0 && F.parseJournal({ finds: [null, { id: 5 }, { id: "x" }] }).length === 0);
  check("дневник: файл читается обратно", JSON.stringify(F.parseJournal(JSON.stringify({ version: 1, finds: j2 }))[0].parts) === JSON.stringify(j2[0].parts));
  const jn = `${F.journalPrefix("my world", "abcDEF0123456789")}${"a".repeat(32)}.json`;
  check("дневник: файл узнаётся только у своего игрока и мира", F.isJournalFile(jn, "my world", "abcDEF0123456789") && !F.isJournalFile(jn, "my world", "abcDEF0123456780")
    && !F.isJournalFile(jn, "my", "abcDEF0123456789") && !F.isJournalFile(jn.replace(".json", "x.json"), "my world", "abcDEF0123456789"), jn);
  const many = (n, s) => Array.from({ length: n }, (_, i) => find([part("main.intro", "x")], { id: `${s}.${i}`, sceneId: s, scene: s }));
  const places = F.byPlace([...many(3, "А"), ...many(9, "Б"), ...many(1, "А").map((f) => ({ ...f, id: "А.9", scene: "А новая" }))]);
  check("дневник: находки собраны по местам, имя места свежее", places.length === 2 && places[0].finds.length === 4 && places[0].name === "А новая");
  const pgs = F.layoutContents(places, 432, 566), high = (p) => p.reduce((h, r) => h + (r.find ? F.ROW.find : F.ROW.chap), 0);
  check("дневник: строки оглавления влезают в страницы", pgs.every((p, i) => high(p) <= (i ? 566 : 432)) && pgs.flat().filter((r) => r.find).length === 13);
  check("дневник: заголовок места не остаётся внизу один и повторяется", pgs.every((p) => !p.length || (p[0].place !== undefined && p.at(-1).find)));
  check("дневник: пустое оглавление — одна страница", F.layoutContents([], 432, 566).length === 1);
  const words = F.findWords(j2[0], () => "Анализ");
  check("дневник: поиск по имени, месту, навыку и тексту без тегов", ["ящик", "погреб", "анализ", "тайник"].every((w) => words.includes(w)) && !F.findWords(find([part("k", "<b>а</b>")])).includes("<"));
  const jcss = readFileSync(join(root, "inspect/styles/journal.css"), "utf8"), jsrc = readFileSync(join(root, "inspect/scripts/journal.mjs"), "utf8");
  check("дневник: высота строк в стилях та же, что в раскладке", new RegExp(`\\.ent \\{[^}]*height: ${F.ROW.find}px`).test(jcss) && new RegExp(`\\.chap \\{[^}]*height: ${F.ROW.chap}px`).test(jcss));
  check("дневник: картинки книги на месте", [...jcss.matchAll(/url\("\.\.\/(assets\/journal\/[\w-]+\.webp)"\)/g)].every((m) => existsSync(join(root, "inspect", m[1])))
    && ["book", "ribbon", "leaf-r", "leaf-l", "shade-r0", "shade-r1", "shade-l0", "shade-l1"].every((n) => existsSync(join(root, `inspect/assets/journal/${n}.webp`))));
  check("дневник: отдаёт только тому, кто спросил, по имени от сервера", /journalOf\(senderId\)[\s\S]{0,160}recipients: \[senderId\]/.test(jsrc));

  // Чтение файлов ГМа: оборванный файл — ошибка, иначе следующая запись стёрла бы тексты
  const { readFile } = await import(pathToFileURL(join(root, "inspect/scripts/store.mjs")).href);
  const had = { fetch: globalThis.fetch, foundry: globalThis.foundry };
  globalThis.foundry = { utils: { getRoute: (x) => x } };
  const read = async (...texts) => {
    globalThis.fetch = async () => ({ ok: true, text: async () => (texts.length > 1 ? texts.shift() : texts[0]) });
    return readFile("x.json").catch(() => "ошибка");
  };
  check("осмотр: оборванный файл не считается пустым", await read('{"zones":{"a') === "ошибка");
  check("осмотр: файл, который как раз дописывали, читается со второго раза", await read("", '{"zones":{}}') === '{"zones":{}}');
  Object.assign(globalThis, had);
  check("дневник: читает файлы тем же чтением", /parseJournal\(await readFile\(path\)\)/.test(readFileSync(join(root, "inspect/scripts/journal-store.mjs"), "utf8")));

  // Синтаксис модулей браузера
  for (const f of SCRIPTS) {
    let ok = true, err = "";
    try { execFileSync(process.execPath, ["--check", join(root, f)], { stdio: "pipe" }); }
    catch (e) { ok = false; err = String(e.stderr ?? e).split("\n").slice(0, 4).join(" "); }
    check(`осмотр: ${f} без синтаксических ошибок`, ok, err);
  }
}

// Отдельный запуск
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let passed = 0;
  const failures = [];
  const check = (name, ok, extra = "") => { if (ok) passed++; else failures.push(extra ? `${name} — ${extra}` : name); };
  await runInspectTests(check);
  console.log(`Inspect selftest: ${passed} прошло, ${failures.length} не прошло`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(failures.length ? 1 : 0);
}

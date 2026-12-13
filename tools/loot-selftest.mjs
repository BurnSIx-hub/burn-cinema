/**
 * 🔥 Добыча — самопроверка логики без Foundry.
 * Отдельно: node tools/loot-selftest.mjs; её же зовёт tools/els-selftest.mjs.
 */

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function runLootTests(check) {
  const X = await import(pathToFileURL(join(root, "loot/scripts/logic.mjs")).href);
  const R = X.normalizeRecord;
  const item = (o = {}) => ({ id: "i1", data: { name: "Кинжал", type: "weapon", system: { price: { value: 5 } } }, ...o });

  const empty = R(null);
  check("добыча: пустая запись не падает", empty.items.length === 0 && empty.coins.max === 0 && empty.check.on && !empty.harvest);
  const junk = R({ coins: { now: "x", max: -4, den: "zz", taken: -1 }, items: [null, { qty: 0, dc: 99 }], equip: { pct: 900 } });
  check("добыча: мусор чинится", junk.coins.now === 0 && junk.coins.den === "gp" && junk.items.length === 2 && junk.items[1].qty === 1 && junk.items[1].dc === 40 && junk.equip.pct === 100, JSON.stringify(junk));
  check("добыча: максимум не меньше «сразу»", R({ coins: { now: 20, max: 5 } }).coins.max === 20);

  // Видимость
  const rec = R({ coins: { now: 20, max: 47 }, items: [item(), item({ id: "i2", check: true, dc: 14 }), item({ id: "i3", eq: true })], equip: { on: false } });
  check("добыча: сразу видно только без проверки", X.visibleItems(rec).map((i) => i.id).join() === "i1");
  check("добыча: надетое скрыто при выключенной настройке", !X.isActive(rec, rec.items[2]));
  check("добыча: сразу 20 монет", X.coinsLeft(rec) === 20);
  const off = R({ ...rec, check: { on: false } });
  check("добыча: проверка выключена — видно всё", X.visibleItems(off).length === 2 && X.coinsLeft(off) === 47);

  // Бросок
  check("добыча: монеты по броску", X.scaleCoins(rec, 12) === 47 && X.scaleCoins(rec, 2) === 20 && X.scaleCoins(rec, -5) === 20 && X.scaleCoins(rec, 7) === 33, String(X.scaleCoins(rec, 7)));
  const ok = X.applyRoll(rec, 15);
  check("добыча: успех открывает вещь и монеты", ok.found.length === 1 && ok.coins === 27 && X.coinsLeft(ok.rec) === 47);
  const bad = X.applyRoll(rec, 7);
  check("добыча: провал — часть монет, вещь спрятана", bad.found.length === 0 && bad.coins === 13 && bad.spoiled.length === 0 && !X.isVisible(bad.rec, bad.rec.items[1]));
  const again = X.applyRoll(ok.rec, 3);
  check("добыча: второй бросок хуже ничего не прячет", X.coinsLeft(again.rec) === 47 && again.coins === 0 && X.isVisible(again.rec, again.rec.items[1]));
  check("добыча: исходная запись не тронута", rec.coins.found === 20 && !rec.items[1].found);
  const hv = X.applyRoll({ ...rec, harvest: true }, 5);
  check("добыча: разделка с провалом портит", hv.spoiled.length === 1 && hv.rec.items[1].spoiled && !X.isVisible(hv.rec, hv.rec.items[1]));
  check("добыча: мусорный бросок безвреден", X.applyRoll(rec, "abc").rec.coins.found === 20);

  // Поломка
  const b1 = X.rollBroken({ items: [item({ eq: true }), item({ id: "z" })], equip: { on: true, pct: 40 } }, () => 0.1);
  check("добыча: ломается только надетое", b1.changed && b1.rec.items[0].broken && !b1.rec.items[1].broken);
  check("добыча: поломка бросается один раз", !X.rollBroken(b1.rec, () => 0.99).changed);
  check("добыча: шанс 0 — не ломается", !X.rollBroken({ items: [item({ eq: true })], equip: { pct: 0 } }, () => 0).rec.items[0].broken);

  // Публичная часть
  const K = X.newKey();
  const hid = X.publicState(K, { items: [item({ check: true })] });
  const none = X.publicState(K, { items: [] });
  check("добыча: флаг не выдаёт спрятанное", JSON.stringify(hid) === JSON.stringify(none), JSON.stringify(hid));
  check("добыча: во флаге нет вещей", Object.keys(X.publicState(K, rec)).sort().join() === "check,harvest,key,left");
  check("добыча: курсор — мешочек, пока не искал", X.bodyMode(hid, "a") === "loot" && X.bodyMode({ ...hid, tried: { a: true } }, "a") === null && X.bodyMode({ ...hid, tried: { a: true } }, "b") === "loot");
  check("добыча: разделка — нож, один раз на всех", X.bodyMode({ key: K, harvest: true, check: true, left: false }, "a") === "skin"
    && X.bodyMode({ key: K, harvest: true, check: true, left: false, tried: { a: true } }, "b") === null
    && X.bodyMode({ key: K, harvest: true, check: true, left: true, tried: { a: true } }, "b") === "loot");
  check("добыча: без проверки пустое тело молчит", X.bodyMode({ key: K, check: false, left: false }, "a") === null && X.bodyMode(null, "a") === null && X.bodyMode({ key: "zz", left: true }, "a") === null);

  // Вкладки окна ГМа
  check("добыча: вкладки", X.bodyTab(null) === "none" && X.bodyTab({}) === "none" && X.bodyTab({ items: [item({ check: true })] }) === "has"
    && X.bodyTab({ items: [item({ taken: true })] }) === "done" && X.bodyTab({ coins: { max: 5, now: 0, taken: 2 } }) === "has" && X.bodyTab({ coins: { max: 5, taken: 5 } }) === "done"
    && X.bodyTab({ items: [item({ eq: true })], equip: { on: false } }) === "done");

  // Делёж
  const sp = X.splitCoins(47, ["a", "b", "c", "d"], "a", true);
  check("добыча: 47 на четверых", sp.a === 14 && sp.b === 11 && sp.c === 11 && sp.d === 11, JSON.stringify(sp));
  check("добыча: делёж не теряет монет", [0, 1, 3, 7, 100].every((n) => Object.values(X.splitCoins(n, ["a", "b", "c"], "b", true)).reduce((s, v) => s + v, 0) === n));
  check("добыча: без дележа всё взявшему", JSON.stringify(X.splitCoins(10, ["a", "b"], "b", false)) === '{"b":10}');
  check("добыча: взявший не в партии — тоже в доле", X.splitCoins(9, ["a", "b"], "z", true).z === 3);

  // Дистанция
  const q = (x, y, w = 100) => ({ x, y, width: w, height: w });
  check("добыча: вплотную и наискосок — 1", X.squaresBetween(q(0, 0), q(100, 0), 100) === 1 && X.squaresBetween(q(0, 0), q(100, 100), 100) === 1);
  check("добыча: через клетку — 2, внахлёст — 0", X.squaresBetween(q(0, 0), q(200, 0), 100) === 2 && X.squaresBetween(q(0, 0), q(50, 0), 100) === 0);
  check("добыча: большое тело меряется от края", X.squaresBetween(q(0, 0, 300), q(300, 100), 100) === 1);

  // Сброс
  const rs = X.resetRecord({ ...ok.rec, coins: { ...ok.rec.coins, taken: 47 }, items: ok.rec.items.map((i) => ({ ...i, taken: true })) });
  check("добыча: сброс возвращает всё", X.coinsLeft(rs) === 20 && X.visibleItems(rs).length === 1 && rs.items.every((i) => !i.taken && !i.found));

  // Файл
  check("добыча: файл своего мира", X.isWorldFile(X.newFileName("beftest"), "beftest") && !X.isWorldFile(X.newFileName("a-b"), "a") && !X.isWorldFile("loot-a-x.json", "a"));
  const throws = (f) => { try { f(); return false; } catch { return true; } };
  check("добыча: битый файл — ошибка, а не пустота", throws(() => X.parseFile("{oops")) && throws(() => X.parseFile("")) && throws(() => X.parseFile("null")));
  check("добыча: чужие ключи в файле отброшены", Object.keys(X.parseFile({ bodies: { bad: {} } })).length === 0);
  const K2 = X.newKey(), K3 = X.newKey(), now = 1e12;
  const bf = X.buildFile({ [K]: rec, [K2]: rec, [K3]: rec, bad: rec }, new Set([K]), { [K3]: now - X.GONE_MS }, now);
  const back = X.readFile(JSON.stringify(bf));
  check("добыча: запись пропавшего тела держится", Object.keys(bf.bodies).sort().join() === [K, K2].sort().join() && bf.gone[K2] === now && !(K in bf.gone) && back.bodies[K].items.length === 3 && back.gone[K2] === now, JSON.stringify(bf.gone));
  const bf2 = X.buildFile(back.bodies, new Set([K, K2]), back.gone, now + 5);
  check("добыча: тело вернулось — срок снят", !(K2 in bf2.gone) && K2 in bf2.bodies);
  check("добыча: через 30 дней запись уходит", !(K2 in X.buildFile(back.bodies, new Set([K]), back.gone, now + X.GONE_MS).bodies));

  // Неопознанная вещь Foundry
  const unk = X.normalizeItem(item({ data: { name: "Меч +2", type: "weapon", system: { identified: false, unidentified: { name: "Меч" } } } }));
  check("добыча: неопознанное из Foundry прячет имя", unk.unident && unk.data.system.identified === true && unk.data.system.unidentified.name === "Меч");
  const unkOff = X.normalizeItem({ ...unk, unident: false });
  check("добыча: ГМ опознал — так и остаётся", !unkOff.unident && X.itemForActor(unkOff).system.identified === true && X.itemForActor(unk).system.identified === false);

  // Вещь для героя
  const src = item({ qty: 3, broken: true, unident: true, clue: true });
  src.data = { ...src.data, _id: "x", folder: "f", system: { price: { value: 5 }, equipped: true, attuned: true, container: "c", identified: true } };
  const given = X.itemForActor(X.normalizeItem(src), { brokenSuffix: "(повреждено)", unidentName: "Нечто" });
  check("добыча: вещь для героя чистая", !("_id" in given) && !("folder" in given) && !given.system.equipped && !given.system.attuned && !("container" in given.system) && given.system.quantity === 3, JSON.stringify(given));
  check("добыча: поломка, неопознанное и улика доезжают", given.name === "Кинжал (повреждено)" && given.system.price.value === 2 && given.system.identified === false && given.system.unidentified.name === "Нечто" && given.flags["burn-cinema"].clue === true);
  check("добыча: запись при выдаче не портится", src.data.name === "Кинжал" && src.data.system.price.value === 5);

  check("добыча: редкость из dnd5e 6.1 и раньше", X.rarityOf({ system: { rarities: ["rare"] } }) === "rare" && X.rarityOf({ system: { rarity: "veryRare" } }) === "veryRare" && X.rarityOf({}) === "");

  // Расклад
  const Y = await import(pathToFileURL(join(root, "loot/scripts/scatter-logic.mjs")).href);
  const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const curve = Array.from({ length: 31 }, (_, i) => Y.valueByCr(i));
  check("расклад: цена растёт с опасностью", curve.every((v, i) => !i || v > curve[i - 1]) && Y.valueByCr(0.25) > 5 && Y.valueByCr("x") === 5 && Y.valueByCr(99) === 40000, curve.join());
  const mobs = [{ id: "a", cr: 5, type: "humanoid" }, { id: "b", cr: 1, type: "undead" }, { id: "c", cr: 2, type: "beast" }, { id: "d", cr: 0, type: "нет такого" }];
  for (const b of [0, 1, 7, 310, 9999]) check(`расклад: доли дают ровно ${b}`, Y.shares(mobs, b).reduce((s, v) => s + v, 0) === b);
  check("расклад: пустой бой не падает", Y.shares([], 100).length === 0 && Object.keys(Y.planScatter([], { budget: 5 })).length === 0);
  const pool = [1, 5, 10, 25, 50, 100, 400, 4000].map((price, i) => ({ uuid: `u${i}`, name: `v${i}`, price, type: ["loot", "consumable", "weapon", "tool"][i % 4], rarity: price >= 4000 ? "rare" : price >= 400 ? "uncommon" : "" }));
  let fit = true, capOk = true, harvestOk = true, nowOk = true, sumMax = 0;
  for (let s = 1; s <= 300; s++) {
    const plan = Y.planScatter(mobs, { budget: 1000, pool, rnd: rng(s) });
    let total = 0;
    for (const m of mobs) {
      const p = plan[m.id];
      const it = p.items.reduce((x, y) => x + y.price, 0), hv = (p.harvest ?? []).reduce((x, y) => x + y.price, 0);
      total += it + hv + p.coins.max;
      if (it + p.coins.max > p.share + 1) fit = false;
      if (p.items.some((x) => Y.rarityRank(x.rarity) > Y.maxRarity(m.cr))) capOk = false;
      if ((m.type === "beast") !== !!p.harvest || (p.harvest && (p.coins.max || p.items.length))) harvestOk = false;
      if (p.coins.now > p.coins.max) nowOk = false;
    }
    sumMax = Math.max(sumMax, total);
  }
  check("расклад: вещи и монеты не дороже доли", fit);
  check("расклад: весь бой в пределах бюджета", sumMax <= 1004, String(sumMax));
  check("расклад: редкость по опасности", capOk);
  check("расклад: со зверя — только части", harvestOk);
  check("расклад: «сразу» не больше «всего»", nowOk);
  const noItems = Y.planScatter(mobs, { budget: 100, pool, items: false, rnd: rng(1) });
  check("расклад: без вещей — только монеты", !noItems.a.items.length && noItems.a.coins.max === noItems.a.share && !noItems.c.harvest);
  const noCoins = Y.planScatter(mobs, { budget: 100, pool, coins: false, rnd: rng(1) });
  check("расклад: без монет", Object.values(noCoins).every((p) => p.coins.max === 0));
  const fx = Y.planScatter([{ id: "a", cr: 3, type: "beast", fixed: [{ uuid: "z", price: 10, rarity: "rare" }] }], { budget: 50, pool, rnd: rng(2) });
  let tools = 0;
  for (let s = 1; s <= 200; s++) if (Y.planScatter([{ id: "u", cr: 3, type: "undead" }], { budget: 60, pool, rnd: rng(s) }).u.items.some((x) => x.type === "tool")) tools++;
  check("расклад: у нежити нет инструментов", tools === 0, String(tools));
  check("расклад: своя таблица главнее типа", !fx.a.harvest && fx.a.items[0].uuid === "z" && fx.a.items[0].check && fx.a.coins.max === 40);
  check("расклад: цена без цены — по редкости", Y.worth(0, "rare", "weapon") === 4000 && Y.worth(0, "uncommon", "consumable") === 200 && Y.worth(7, "rare", "weapon") === 7 && Y.worth(0, "", "loot") === 0);
  check("расклад: сложность боя", Y.difficultyOf(10, [50, 75, 100]) === "trivial" && Y.difficultyOf(60, [50, 75, 100]) === "low" && Y.difficultyOf(80, [50, 75, 100]) === "moderate" && Y.difficultyOf(120, [50, 75, 100]) === "high" && Y.difficultyOf(500, [50, 75, 100]) === "deadly" && Y.difficultyOf(5, null) === "unknown");
  check("расклад: тяжёлый бой щедрее", Y.suggestBudget(mobs, "high") > Y.suggestBudget(mobs, "low"));
  check("расклад: пометка auto хранится", X.normalizeItem({ auto: 1 }).auto === true && X.normalizeItem({}).auto === false);
  for (const t of Object.values(Y.TYPES)) for (const k of t.harvest ?? []) if (!Y.HARVEST_IMG[k]) check(`расклад: картинка части ${k}`, false);

  // Спор
  check("спор: ценное и неопознанное", Y.isContested({}, "rare", "value", 2) && Y.isContested({ unident: true }, "", "value", 2) && !Y.isContested({}, "common", "value", 2) && !Y.isContested({}, "", "value", 4));
  check("спор: один герой, улика, выключено — без спора", !Y.isContested({}, "rare", "value", 1) && !Y.isContested({ clue: true }, "rare", "all", 3) && !Y.isContested({}, "rare", "none", 3));
  check("спор: победитель и ничья", Y.winnerOf({ a: 5, b: 17 }).winner === "b" && Y.winnerOf({ a: 9, b: 9, c: 2 }).winner === null && Y.winnerOf({ a: 9, b: 9, c: 2 }).tied.join() === "a,b");

  // Файлы модуля
  const mod = JSON.parse(readFileSync(join(root, "module.json"), "utf8"));
  const files = [...mod.esmodules, ...mod.styles, ...mod.languages.map((l) => l.path)].filter((f) => f.startsWith("loot/"));
  check("добыча: подключена в module.json", files.length === 2 + mod.languages.filter((l) => l.path.startsWith("loot/")).length && files.length >= 5 && files.every((f) => existsSync(join(root, f))), files.join());
  const css = readFileSync(join(root, "loot/styles/loot.css"), "utf8");
  const looks = readFileSync(join(root, "loot/scripts/panel.mjs"), "utf8").match(/LOOKS = \[([^\]]+)\]/)[1].match(/\w+/g);
  const ruLook = JSON.parse(readFileSync(join(root, "loot/lang/ru.json"), "utf8")).BURNLOOT.Look;
  check("добыча: у каждого вида окна есть имя и стиль", looks.length === 3 && looks.every((k) => ruLook[k] && css.includes(`.burn-loot-panel.look-${k} `)), looks.join());
  const urls = [...css.matchAll(/url\("\.\.\/([^"]+)"\)/g)].map((m) => m[1]);
  check("добыча: картинки стилей на месте", urls.length >= 5 && urls.every((u) => existsSync(join(root, "loot", u))), urls.join());
  const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? flat(v, `${p}${k}.`) : [`${p}${k}`]));
  const ru = JSON.parse(readFileSync(join(root, "loot/lang/ru.json"), "utf8")), en = JSON.parse(readFileSync(join(root, "loot/lang/en.json"), "utf8"));
  check("добыча: ключи ru и en совпадают", flat(ru).sort().join() === flat(en).sort().join());
  const have = new Set(flat(ru).map((k) => k.replace("BURNLOOT.", "")));
  const miss = [];
  for (const f of ["main", "panel", "manager", "store", "logic", "scatter-logic", "scatter", "contest", "badge", "drag"]) {
    const path = join(root, `loot/scripts/${f}.mjs`), code = readFileSync(path, "utf8");
    for (const m of code.matchAll(/\bLF?\("([A-Za-z.]+)"/g)) if (!have.has(m[1])) miss.push(`${f}:${m[1]}`);
    for (const m of code.matchAll(/note\(user, "([A-Za-z]+)"|deny: "([A-Za-z]+)"/g)) if (!have.has(m[1] ?? m[2])) miss.push(`${f}:${m[1] ?? m[2]}`);
    let syntax = true;
    try { execFileSync(process.execPath, ["--check", path], { stdio: "pipe" }); } catch { syntax = false; }
    check(`добыча: синтаксис ${f}.mjs`, syntax);
  }
  check("добыча: все строки переведены", miss.length === 0, miss.join());
  const main = readFileSync(join(root, "loot/scripts/main.mjs"), "utf8");
  check("добыча: место токена — сохранённое, не анимация", !/\.bounds/.test(main.slice(main.indexOf("function rectOf"), main.indexOf("const levelOf"))));
  check("добыча: шёпота нет (он уходит всем клиентам)", !/whisper/.test(main));
  check("добыча: ответы игроку только адресно", [...main.matchAll(/socket\.emit\(SOCKET, \{[^;]*;/g)].every((m) => m[0].includes("recipients")));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let ok = 0;
  const bad = [];
  await runLootTests((n, c, d = "") => (c ? ok++ : bad.push(`${n} ${d}`)));
  console.log(`Добыча: ${ok} прошло, ${bad.length} не прошло`);
  for (const b of bad) console.log(`  ✗ ${b}`);
  process.exit(bad.length ? 1 : 0);
}

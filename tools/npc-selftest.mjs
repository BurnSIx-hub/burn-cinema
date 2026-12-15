/**
 * 🃏 Карточки NPC — самопроверка без Foundry.
 * Отдельно: node tools/npc-selftest.mjs; её же зовёт tools/els-selftest.mjs.
 */

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function runNpcTests(check) {
  const S = await import(pathToFileURL(join(root, "npc/scripts/store.mjs")).href);

  // Имя файла базы
  const name = S.newFileName("my world");
  check("npc: имя файла базы своего мира", S.isWorldFile(name, "my world") && /^npc-my_world-[0-9a-f]{32}\.json$/.test(name), name);
  check("npc: файл мира «a-b» не берётся миром «a»", !S.isWorldFile(S.newFileName("a-b"), "a"));
  check("npc: два имени не совпадают", S.newFileName("w") !== S.newFileName("w"));

  // Разбор файла
  const parsed = S.parseBase(JSON.stringify({ version: 1, cards: [{ id: "a", name: "A" }, null, { name: "без id" }, { id: "b" }] }));
  check("npc: файл базы — мусор отброшен", parsed.map(c => c.id).join() === "a,b");
  check("npc: старый формат — просто массив", S.parseBase('[{"id":"x"}]').length === 1);
  let threw = false; try { S.parseBase("{нет"); } catch { threw = true; }
  check("npc: битый файл — ошибка, а не пустая база", threw);
  threw = false; try { S.parseBase('{"cards":5}'); } catch { threw = true; }
  check("npc: файл без списка — ошибка", threw);

  // Склейка
  const m = S.mergeCards([{ id: "a", v: 1 }, { id: "b" }], [{ id: "a", v: 2 }, { id: "c" }]);
  check("npc: склейка — поздний главнее, порядок сохранён", m.map(c => c.id + (c.v ?? "")).join() === "a2,b,c");

  // Что публиковать
  const base = [{ id: "a", name: "новое имя" }, { id: "b" }, { id: "c" }];
  const players = { u1: ["a"], u2: ["a", "c", "zzz"], u3: "битое" };
  const pub = S.publishedFrom(base, players);
  check("npc: в общей настройке только выданные", pub.map(c => c.id).join() === "a,c");
  check("npc: выданная карточка берётся из базы (свежая правка)", pub[0].name === "новое имя");
  check("npc: невыданная не публикуется", !pub.some(c => c.id === "b"));
  check("npc: удалённая из базы снимается и у игроков", S.publishedFrom([{ id: "c" }], players).map(c => c.id).join() === "c");
  check("npc: пусто у всех — публиковать нечего", S.publishedFrom(base, {}).length === 0);
  const secret = S.publishedFrom([{ id: "a", name: "A", folder: "f1", givenAt: { u1: 1 } }], { u1: ["a"] })[0];
  check("npc: папка и даты выдачи не уходят игрокам", secret && !("folder" in secret) && !("givenAt" in secret) && secret.name === "A");

  // Файл базы с папками
  const withFolders = S.parseBaseFile(JSON.stringify({ version: 1, cards: [{ id: "a" }], folders: [{ id: "f1", name: "Таверна" }, { id: "f2" }, null] }));
  check("npc: папки читаются из файла, мусор отброшен", withFolders.folders.map(f => f.id).join() === "f1" && withFolders.cards.length === 1);
  check("npc: старый файл без папок — пустой список", S.parseBaseFile('{"cards":[]}').folders.length === 0);

  // Папки картотеки
  const fc = [{ id: "a", folder: "f1" }, { id: "b" }, { id: "c", folder: "gone" }, { id: "d", folder: "f1" }];
  const ff = [{ id: "f1", name: "Таверна" }];
  check("npc: папка — свои карточки", S.cardsInFolder(fc, ff, "f1").map(c => c.id).join() === "a,d");
  check("npc: «Без папки» — и карточки удалённой папки", S.cardsInFolder(fc, ff, "none").map(c => c.id).join() === "b,c");
  check("npc: «Все карточки» — все", S.cardsInFolder(fc, ff, "all").length === 4);

  // Чистка коллекций
  const dirty = { u1: ["a", "dead", "a"], u2: ["dead"], gone: ["a"], u3: "битое" };
  const clean = S.prunePlayerCards(dirty, ["a", "b"], ["u1", "u2", "u3"]);
  check("npc: из коллекций уходят удалённые карточки, игроки и повторы", JSON.stringify(clean) === '{"u1":["a"]}', JSON.stringify(clean));
  check("npc: чистая коллекция не перезаписывается", S.prunePlayerCards({ u1: ["a", "b"] }, ["a", "b"], ["u1"]) === null);
  check("npc: порядок получения сохраняется", S.prunePlayerCards({ u1: ["b", "x", "a"] }, ["a", "b"], ["u1"]).u1.join() === "b,a");

  // Раскладка арта: редактор не подменяет то, что строит карточка
  const main = readFileSync(join(root, "npc/scripts/main.mjs"), "utf8");
  check("npc: карточка строит арт через artImg", (main.match(/const artInner = artImg\(card\);/g) ?? []).length === 2);
  check("npc: картинка арта со стилем artImgStyle", /function artImg\(card\)[\s\S]*?style="' \+ artImgStyle\(card\)/.test(main));
  check("npc: редактор не переписывает ширину и высоту арта", !/artEl\.style\.(width|height)\s*=/.test(main));
  check("npc: в Мастерской сдвиг мыши делится на масштаб карточки", /\(ev\.clientX - sx\) \/ STAGE_SCALE/.test(main));
  check("npc: игрок получает карточку без полей ГМа", (main.match(/card: publicCard\(card\)/g) ?? []).length === 3);

  // Тексты: каждый ключ из кода есть во всех языках
  const store = readFileSync(join(root, "npc/scripts/store.mjs"), "utf8");
  const keys = new Set([...(main + store).matchAll(/\bLF?\("([A-Za-z.]+)"/g)].map(m => m[1]));
  for (const m of main.matchAll(/"NPCCARDS\.([A-Za-z.]+)"/g)) keys.add(m[1]);
  for (const lang of ["ru", "en", "es"]) {
    const dict = JSON.parse(readFileSync(join(root, `npc/lang/${lang}.json`), "utf8"));
    const missing = [...keys].filter(k => !(`NPCCARDS.${k}` in dict));
    check(`npc: все строки окна есть в ${lang}.json`, !missing.length, missing.join(", "));
  }
  check("npc: данные карточки уходят только адресатам", (main.match(/type: "(receiveCard|showReveal)"[^\n]*\{ recipients:/g) ?? []).length === 3);

  const css = readFileSync(join(root, "npc/styles/npc-cards.css"), "utf8");
  const fxScale = css.match(/\.npc-fx-scale \{[^}]*\}/)?.[0] ?? "";
  check("npc: показ и осмотр крупнят zoom, а не scale() (иначе мыло)", /zoom: var\(--rs/.test(fxScale) && !/scale\(/.test(fxScale));
  const art = css.match(/\.npc-card-art img \{[^}]*\}/)?.[0] ?? "";
  check("npc: арт вписан в окно и масштабируется от середины верха", /height: 100%/.test(art) && /transform-origin: top center/.test(art));
  const whole = css.match(/\.npc-card-art img\[data-ar\] \{[^}]*\}/)?.[0] ?? "";
  check("npc: загрузившийся арт лежит целиком, масштаб от середины верха окна",
    /container-type: size/.test(css.match(/\n\.npc-card-art \{[^}]*\}/)?.[0] ?? "")
    && /--w: max\(100cqw, 100cqh \* var\(--ar\)\)/.test(whole) && /--h: max\(100cqh, 100cqw \/ var\(--ar\)\)/.test(whole)
    && /transform-origin: 50% calc\(\(var\(--h\) - 100cqh\) \/ 2\)/.test(whole));
  const fxSrc = readFileSync(join(root, "npc/scripts/fx.mjs"), "utf8");
  check("npc: соотношение сторон ловят окно, показ и осмотр",
    /this\.element\.addEventListener\("load", onArtLoad, true\)/.test(main) && /fit: onArtLoad/.test(main)
    && (fxSrc.match(/ov\.addEventListener\("load", opts\.fit, true\)/g) ?? []).length === 2);
  check("npc: в Мастерской арт тянут за окно, невидимый край картинки мышь не ловит",
    /makeDraggable\(artWin,/.test(main) && /\.npc-stage \.npc-card-art img \{ pointer-events: none; \}/.test(css));
  check("npc: слой арта объёмной рамки обрезан по себе (без лишней прокрутки)", /overflow: clip;/.test(css.match(/\.npc-rl-fig \{[^}]*\}/)?.[0] ?? ""));
  check("npc: показ подгоняет уже загруженный арт до появления", /if \(i\.complete\) opts\.fit\?\.\(\{ target: i \}\)/.test(fxSrc));
  check("npc: подпись на подложке — светлой или тёмной", /\[data-tone="light"\] \.npc-card-text \{[^}]*background/.test(css) && /\[data-tone="dark"\] \.npc-card-text \{[^}]*background/.test(css));
  check("npc: описание больше не через mix-blend-mode", !/mix-blend-mode: difference/.test(css));
  check("npc: стили окна не выходят за его пределы", !/^\.npc-(bar|btn|pill|side|grid|folders|form)\b/m.test(css));

  // Объёмные рамки
  const relief = [...main.matchAll(/relief: "(\w+)"/g)].map(m => m[1]);
  check("npc: пять старых рамок и четыре чеканные — объёмные", relief.join() === "arcane,adventure,argent,divine,map,gold,silver,bronze,dark", relief.join());
  const OLD5 = ["arcane", "adventure", "argent", "divine", "map"];
  const missing = [];
  for (const m of relief) for (const f of ["base", "back", "info", "foil", ...["c", "l", "r", "u", "d"].map(k => "frame-" + k)]) {
    const file = f.startsWith("frame-") ? `frame-${m}-${f.slice(6)}.webp` : `${f}-${m}.webp`;
    if (!existsSync(join(root, "npc/assets/cards/relief", file))) missing.push(file);
  }
  if (!existsSync(join(root, "npc/assets/cards/relief/pop.webp"))) missing.push("pop.webp");
  for (const m of OLD5) if (!existsSync(join(root, `npc/assets/cards/relief/pop-${m}.webp`))) missing.push(`pop-${m}.webp`);
  check("npc: все слои чеканных рамок на месте", !missing.length, missing.join(", "));
  const rb = main.match(/function buildReliefHTML[\s\S]*?\n\}/)?.[0] ?? "";
  check("npc: у объёмной карточки арт ставится тем же стилем", /artImg\(card\)/.test(rb) && /class="npc-card-art"/.test(rb));
  const rArt = css.match(/\.npc-relief \.npc-card-art \{[^}]*\}/)?.[0] ?? "";
  check("npc: окно арта объёмной карточки того же размера", /width: 74%/.test(rArt) && /height: 51\.07%/.test(rArt) && /top: 29\.88%/.test(rArt));
  check("npc: фольга сохраняется", /foil: !!d\.foil/.test(main));
  check("npc: в Мастерской наклон не вмешивается", /closest\("\.npc-stage"\)/.test(main));
  check("npc: слушатель наклона один и живёт с окном", /this\.element\.addEventListener\("pointermove", onTiltMove/.test(main) && (main.match(/addEventListener\("pointermove", onTiltMove/g) ?? []).length === 1);
  check("npc: лицевые слои прячутся при перевороте", /\.npc-rl-tilt > \* \{[^}]*backface-visibility: hidden/.test(css) && /\.npc-fx-back, \.npc-fx-info \{[^}]*rotateY\(180deg\)[^}]*backface-visibility: hidden/.test(css));
  // 3D не сплющивается: прозрачность и наложение — не на слоях с preserve-3d
  const fx = readFileSync(join(root, "npc/scripts/fx.mjs"), "utf8");
  const flyAnim = fx.match(/fly\.animate\(\[[\s\S]*?\]/)?.[0] ?? "";
  check("npc: в полёте карточки нет opacity (сплющивает 3D)", flyAnim && !/opacity/.test(flyAnim));
  const glare = css.match(/\.npc-rl-glare \{[^}]*\}/)?.[0] ?? "";
  check("npc: фольга внутри плоской рамки, блик без mix-blend-mode", /<div class="npc-rl-frame">' \+ light \+ '<div class="npc-rl-foil"><\/div><\/div>'/.test(main) && glare && !/mix-blend-mode:/.test(glare));
  const insPop = css.match(/@keyframes npcInsIn \{[^\n]*\}/)?.[0] ?? "";
  check("npc: появление в осмотре без opacity на 3D-слое", insPop && !/opacity/.test(insPop));
  // Оборот с текстом ГМа
  check("npc: текст оборота сохраняется и обрезается", /lore: String\(d\.lore \?\? ""\)\.trim\(\)\.slice\(0, LORE_MAX\)/.test(main));
  check("npc: текст оборота не в списке полей ГМа (уходит держателям)", !S.GM_ONLY_FIELDS.includes("lore"));
  check("npc: правая кнопка в коллекции открывает оборот", /addEventListener\("contextmenu", \(e\) => \{ e\.preventDefault\(\); open\(card, true\)/.test(main));
  const infoMissing = relief.filter(m => !existsSync(join(root, `npc/assets/cards/relief/info-${m}.webp`)));
  check("npc: фон оборота для каждого металла", !infoMissing.length, infoMissing.join(", "));
  check("npc: оборот экранирует текст ГМа", /esc\(lore\)/.test(fx));
  // Старые рамки: окно арта прежнее, у каждой своя маска выхода арта, фольги и зона подписи
  const noOwn = OLD5.filter(m => !css.includes(`.npc-relief[data-metal="${m}"] .npc-rl-fig { -webkit-mask-image: url("../assets/cards/relief/pop-${m}.webp")`)
    || !css.includes(`.npc-relief[data-metal="${m}"] .npc-rl-foil {`)
    || !css.includes(`.npc-relief[data-metal="${m}"] .npc-card-art { top: 36%; left: 18%; width: 59%; height: 49.52%; }`)
    || !css.includes(`.npc-relief[data-metal="${m}"][data-place="under"] {`) || !css.includes(`.npc-relief[data-metal="${m}"][data-place="window"] {`)
    || !css.includes(`.npc-fx-info[data-metal="${m}"] .npc-fx-info-text {`));
  check("npc: у пяти старых рамок свои маски, окно арта и зоны подписи", !noOwn.length, noOwn.join(", "));
  check("npc: подпись под окном или в окне — сохраняется", /textPlace: textPlace\(d\)/.test(main) && /data-place="' \+ place \+ '"/.test(main));
  check("npc: в окне подпись всегда светлая", /place === "under" && DARK_INK_TEMPLATES\.has\(tmpl\.id\) \? "dark" : "light"/.test(main));
  check("npc: маски объёмной карточки — путями от стилей", !/--npc-(pop|foil)/.test(main) && /url\("\.\.\/assets\/cards\/relief\/pop\.webp"\)/.test(css));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let passed = 0; const failures = [];
  const check = (n, ok, d) => { if (ok) passed++; else failures.push(d ? `${n} — ${d}` : n); };
  await runNpcTests(check);
  console.log(`NPC selftest: ${passed} прошло, ${failures.length} не прошло`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(failures.length ? 1 : 0);
}

/**
 * Нарратор — самопроверка логики без Foundry. Её зовёт tools/els-selftest.mjs.
 * Проверяются: приведение данных, время показа, порядок сценария, перенос старой истории, строки.
 */

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "narrator");

export async function runNarratorTests(check) {
  const { LOOKS, ANIM_IN, ANIM_OUT, ALIGN, EFFECTS, SIGNS, TONES, afterCue, filePrefix, hasText, isWorldFile, migrateHistory, moveCue, normalizeCue, normalizeStore, pickCue, timing } =
    await import(pathToFileURL(join(root, "scripts/logic.mjs")).href);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // Данные
  const empty = normalizeCue(null);
  check("нарратор: пустая надпись — рассказчик, всем, время само", empty.look === "narrator" && empty.hold === "auto" && !empty.to.length && !hasText(empty));
  check("нарратор: приведённое не меняется повторно", LOOKS.every((look) => {
    const c = normalizeCue({ look, text: "а", to: ["u"], hold: 7, over: true, pos: { x: 10, y: 20 }, style: { font: "Caveat", size: 130, color: "#aabbcc", inSec: 2, animIn: "type" } });
    return same(c, normalizeCue(c));
  }));
  const bad = normalizeCue({ look: "x", text: 5, to: ["a", "a", 3], hold: "ой", pos: { x: 1, y: 1 }, style: { font: "x;}", color: "red", size: 9999, width: -5, animIn: "boom", inSec: "" } });
  check("нарратор: мусор чинится", bad.look === "narrator" && bad.text === "" && same(bad.to, ["a"]) && bad.hold === "auto" && bad.pos === null
    && bad.style.font === "" && bad.style.color === "" && bad.style.size === 250 && bad.style.width === 20 && bad.style.animIn === "" && bad.style.inSec === null, JSON.stringify(bad));
  check("нарратор: 0 — пока не уберут, место не уходит за экран", normalizeCue({ hold: 0 }).hold === 0 && same(normalizeCue({ look: "letter", pos: { x: -9, y: 300 } }).pos, { x: 0, y: 100 }));
  check("нарратор: главе хватает строки сверху", hasText(normalizeCue({ look: "chapter", kick: "Глава" })) && !hasText(normalizeCue({ look: "plain", kick: "Глава", text: " \n" })));

  const sky = normalizeCue({ look: "chapter", style: { sign: "moon", tone: "ice" } }).style;
  check("нарратор: знак и цвет главы", sky.sign === "moon" && sky.tone === "ice" && bad.style.sign === SIGNS[0] && bad.style.tone === TONES[0]
    && normalizeStore({ looks: [{ id: "l", look: "chapter", style: sky }] }).looks[0].style.sign === "moon");
  const src = readFileSync(join(root, "scripts/sky.mjs"), "utf8");
  check("нарратор: у каждого знака и цвета есть рисунок", [...SIGNS, ...TONES].every((k) => new RegExp(`\\b${k}: \\[`).test(src)));

  const { hasFx } = await import(pathToFileURL(join(root, "scripts/fx.mjs")).href);
  check("нарратор: каждый эффект написан", EFFECTS.every(hasFx));
  const fx = (s) => normalizeCue({ style: s }).style;
  check("нарратор: эффект и сила", fx({ fx: "dust", power: 150 }).fx === "dust" && fx({ power: 9999 }).power === 200 && fx({ fx: "toString" }).fx === "" && fx({}).power === 100);

  // Время
  const t = (c) => timing(normalizeCue(c));
  check("нарратор: время всегда число больше нуля", LOOKS.every((look) => ["", ...ANIM_IN].every((animIn) => ["", "раз", "слово ".repeat(800)].every((text) => {
    const r = t({ look, text, style: { animIn } });
    return Number.isFinite(r.total) && r.total >= 3000 && r.appear >= 0 && r.appear < 10000 && r.step >= 0;
  }))));
  check("нарратор: пока не уберу — без конца", t({ text: "а", hold: 0 }).total === Infinity);
  check("нарратор: свои секунды — после появления", Math.abs(t({ text: "раз два", hold: 10 }).total - t({ text: "раз два", hold: 10 }).appear - 10000) < 1e-6);
  const own = t({ text: "раз два три четыре", style: { inSec: 4 } });
  check("нарратор: своё время появления", Math.abs(own.appear - own.lead - 4000) < 1, JSON.stringify(own));
  check("нарратор: длинный текст держится дольше", t({ text: "слово ".repeat(60) }).total > t({ text: "слово ".repeat(10) }).total);
  check("нарратор: «сразу» — без ожидания подложки", t({ look: "letter", text: "раз два", style: { animIn: "instant" } }).appear === 0);

  // Сценарий
  const cues = ["a", "b", "c", "d"].map((id) => ({ id, shown: id === "a" }));
  check("нарратор: клавиша берёт выбранную, если её не показали", pickCue(cues, "c").id === "c");
  check("нарратор: показанную пропускает", pickCue(cues, "a").id === "b");
  check("нарратор: без выбора — первая непоказанная", pickCue(cues, null).id === "b" && pickCue(cues, "нет такой").id === "b");
  check("нарратор: после последней возвращается к пропущенным", pickCue([{ id: "a" }, { id: "b", shown: true }], "b").id === "a");
  check("нарратор: всё показано — нечего", pickCue([{ id: "a", shown: true }], "a") === null && pickCue([], null) === null);
  check("нарратор: после показа — следующая, с последней никуда", afterCue(cues, "a") === "b" && afterCue(cues, "d") === "d");
  const ids = (l) => l.map((c) => c.id).join("");
  check("нарратор: перестановка", ids(moveCue(cues, "d", "a")) === "dabc" && ids(moveCue(cues, "a", "c")) === "bacd" && ids(moveCue(cues, "a")) === "bcda" && ids(moveCue(cues, "b", "b")) === "abcd" && ids(moveCue(cues, "x", "a")) === "abcd");
  const store = normalizeStore({ scripts: [{ id: "s", name: "Вечер", cues: [{ id: "1", text: "а", shown: true }, null, { text: "без id" }] }, 5], looks: [{ id: "l", name: "Мой", look: "letter", pos: { x: 5, y: 5 }, style: { size: 80 } }] });
  check("нарратор: файл приводится и не теряет своё", store.scripts.length === 1 && store.scripts[0].cues.length === 1 && store.scripts[0].cues[0].shown && store.looks[0].style.size === 80 && store.looks[0].pos.x === 5 && same(store, normalizeStore(store)));
  const hex = "0123456789abcdef".repeat(2);
  check("нарратор: файл только своего мира", isWorldFile(`${filePrefix("para")}${hex}.json`, "para") && !isWorldFile(`${filePrefix("para-test")}${hex}.json`, "para")
    && !isWorldFile(`${filePrefix("para")}${hex}.json`, "para-test") && !isWorldFile(`${filePrefix("para")}${hex}.json.bak`, "para"));
  check("нарратор: пустой файл", same(normalizeStore("ой"), { version: 1, scripts: [], looks: [] }));

  // История прежнего нарратора
  const old = migrateHistory([
    { style: { font: "Pacifico", fontSize: 64, color: "#ff0000", align: "left", maxWidth: 50, animIn: "typewriter", animOut: "slide-top", duration: 5, outline: true, outlineColor: "#000000" },
      messages: [{ text: "Раз", position: "bottom-left" }, { text: "Два", position: "custom", posX: 30, posY: 40 }, { text: " " }], targets: ["u1"] },
    { text: "Совсем старая", position: "middle-center" }, null, {},
  ]);
  check("нарратор: старая история переносится", old.length === 3 && old[0].look === "plain" && old[0].style.font === "Pacifico" && old[0].style.size === 99
    && old[0].style.animIn === "type" && old[0].style.animOut === "top" && old[0].style.outline === "#000000" && old[0].hold === 5
    && same(old[0].to, ["u1"]) && old[0].pos.x === 29 && same(old[1].pos, { x: 30, y: 40 }) && old[2].pos === null && old[2].hold === "auto", JSON.stringify(old));
  check("нарратор: истории не было", !migrateHistory(null).length);

  // Строки: языки совпадают, всё названное в коде есть, лишнего нет
  const lang = (f) => JSON.parse(readFileSync(join(root, "lang", f), "utf8"));
  const ru = lang("ru.json"), en = lang("en.json");
  check("нарратор: ключи ru и en совпадают", same(Object.keys(ru), Object.keys(en)));
  const code = readdirSync(join(root, "scripts")).map((f) => readFileSync(join(root, "scripts", f), "utf8")).join("\n");
  const used = new Set([...code.matchAll(/(?:\bLF?\(|tool\("[\w-]+", "[\w-]+", |NARRATOR\.)"?([A-Z]\w+)"?/g)].map((m) => `NARRATOR.${m[1]}`));
  for (const [list, pre] of [[LOOKS, "Looks"], [LOOKS, "Samples"], [[...ANIM_IN, ...ANIM_OUT], "Anim"], [ALIGN, "Aligns"], [SIGNS, "Signs"], [TONES, "Tones"], [EFFECTS, "Effects"], [["narratorNext", "narratorHide", "narratorNextHint", "narratorHideHint"], "Keys"]]) {
    for (const k of list) used.add(`NARRATOR.${pre}.${k}`);
  }
  for (const m of code.matchAll(/\? "(\w+)" : "(\w+)"\)/g)) { used.add(`NARRATOR.${m[1]}`); used.add(`NARRATOR.${m[2]}`); }
  const missing = [...used].filter((k) => !(k in ru) && !/^NARRATOR\.(Looks|Samples|Anim|Aligns|Signs|Tones|Effects|Keys|[a-z].*)$/.test(k));
  check("нарратор: у каждой строки кода есть перевод", !missing.length, missing.join(", "));
  const extra = Object.keys(ru).filter((k) => !used.has(k));
  check("нарратор: лишних строк нет", !extra.length, extra.join(", "));
}

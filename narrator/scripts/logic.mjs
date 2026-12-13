/** Нарратор: данные надписи и чистые расчёты. Без Foundry — их гоняет tools/narrator-selftest.mjs. */

/** Виды надписи: порядок плиток в окне. */
export const LOOKS = ["narrator", "titles", "chapter", "line", "letter", "whisper", "plain"];
/** Эти надписи можно поставить в любое место экрана; у остальных место своё. */
export const FREE = new Set(["letter", "whisper", "plain"]);
export const FONTS = ["Alegreya", "Caveat", "Pacifico", "Palatino Linotype", "Georgia", "Times New Roman"];
export const ANIM_IN = ["words", "type", "fade", "scale", "top", "bottom", "instant"];
export const ANIM_OUT = ["fade", "scale", "top", "bottom", "instant"];
export const ALIGN = ["left", "center", "right"];
/** Рисунок над названием главы: знак в круге и цвет линий. Первый — если не выбрано. */
export const SIGNS = ["star", "wave", "moon", "sword", "none"];
export const TONES = ["gold", "ice", "blood", "moss"];
/** Эффекты на тексте (fx.mjs). Пустое значение — без эффекта. */
export const EFFECTS = ["glitch", "static", "runes", "tremble", "water", "double", "flicker", "dust", "drip"];

/** Своё появление вида: пока ГМ не выбрал другое. */
const LOOK_ANIM = { narrator: "words", titles: "fade", chapter: "sky", line: "words", letter: "ink", whisper: "whisper", plain: "fade" };
/** Сколько мс до текста: сперва ложится подложка. */
const LEAD = { narrator: 500, titles: 700, chapter: 1450, line: 450, letter: 750, whisper: 400, plain: 0 };
/** Пауза между словами (у печатной машинки — между буквами), мс. */
const STEP = { words: 110, ink: 120, whisper: 300, type: 45 };
/** Сколько проявляется одно слово или весь текст разом, мс. */
const DUR = { words: 550, ink: 500, whisper: 1500, type: 1, sky: 1500, fade: 1100, scale: 900, top: 900, bottom: 900, instant: 0 };
const LONGEST = 7000; // длинный текст всё равно появляется не дольше
const MAX_TEXT = 5000;

const str = (v, max = 300) => (typeof v === "string" ? v : "").slice(0, max);
const oneOf = (v, list) => (list.includes(v) ? v : "");
const num = (v, min, max, def) => (v === null || v === "" || !Number.isFinite(+v) ? def : Math.min(max, Math.max(min, +v)));
const color = (v) => (/^#[0-9a-f]{6}$/i.test(v) ? v : "");

/** Пустое значение = «как у вида». */
function normalizeStyle(s) {
  s = s && typeof s === "object" ? s : {};
  return {
    font: oneOf(s.font, FONTS),
    size: num(s.size, 40, 250, 100),          // % от размера вида
    color: color(s.color),
    outline: color(s.outline),
    align: oneOf(s.align, ALIGN),
    width: +s.width ? num(s.width, 20, 100, 0) : 0,        // % экрана, 0 — как у вида
    animIn: oneOf(s.animIn, ANIM_IN),
    animOut: oneOf(s.animOut, ANIM_OUT) || "fade",
    inSec: num(s.inSec, 0, 20, null),         // null — само
    sign: oneOf(s.sign, SIGNS) || SIGNS[0],
    tone: oneOf(s.tone, TONES) || TONES[0],
    fx: oneOf(s.fx, EFFECTS),
    power: num(s.power, 25, 200, 100),        // сила эффекта, %
  };
}

/** Надпись из файла, из истории или по сети приводим к одному виду. */
export function normalizeCue(c) {
  c = c && typeof c === "object" ? c : {};
  const look = oneOf(c.look, LOOKS) || "narrator";
  const p = c.pos;
  return {
    look,
    own: str(c.own, 40),                      // id своего вида: только чтобы подсветить плитку
    text: str(c.text, MAX_TEXT),
    kick: str(c.kick),                        // строка над названием главы
    name: str(c.name),                        // кто говорит
    img: str(c.img, 2000),
    to: Array.isArray(c.to) ? [...new Set(c.to.filter((x) => typeof x === "string"))] : [], // пусто = все
    hold: c.hold === 0 ? 0 : num(c.hold, 1, 600, "auto"), // 0 — пока не уберут
    over: c.over === true,                    // не убирать прежнюю
    pos: FREE.has(look) && p && Number.isFinite(p.x) && Number.isFinite(p.y)
      ? { x: num(p.x, 0, 100, 50), y: num(p.y, 0, 100, 50) } : null,
    style: normalizeStyle(c.style),
  };
}

/** Есть ли что показывать: у главы хватит и строки сверху. */
export const hasText = (c) => !!(c.text.trim() || (c.look === "chapter" && c.kick.trim()));

/** Время надписи. Считают одинаково у ГМа и у игроков, поэтому по сети не ходит. */
export function timing(cue) {
  const anim = cue.style.animIn || LOOK_ANIM[cue.look];
  const chars = [...cue.text].length;
  const parts = anim === "type" ? chars : cue.text.split(/\s+/).filter(Boolean).length;
  const lead = anim === "instant" ? 0 : LEAD[cue.look];
  let dur = DUR[anim];
  let step = STEP[anim] ?? 0;
  const own = cue.style.inSec;
  if (own !== null && anim !== "instant") {
    if (step) { dur = Math.min(dur, own * 1000); step = Math.max(0, own * 1000 - dur) / Math.max(1, parts - 1); } else dur = own * 1000;
  } else if (step) step = Math.min(step, LONGEST / Math.max(1, parts));
  const appear = lead + step * Math.max(0, parts - 1) + dur;
  // «По длине текста»: читают с ~18 знаков в секунду, и часть уже прочли, пока текст появлялся
  const hold = cue.hold === 0 ? Infinity : cue.hold === "auto" ? Math.max(3000, 1500 + chars * 55 - appear / 2) : cue.hold * 1000;
  return { anim, lead, step, dur, appear, total: appear + hold };
}

/** Какую заготовку показать по горячей клавише: выбранную, иначе следующую непоказанную. */
export function pickCue(cues, selected) {
  const i = cues.findIndex((c) => c.id === selected);
  if (i >= 0 && !cues[i].shown) return cues[i];
  return cues.slice(i + 1).find((c) => !c.shown) ?? (i < 0 ? null : cues.slice(0, i).find((c) => !c.shown)) ?? null;
}

/** Кого выбрать после показа: идём по порядку, с последней никуда не уходим. */
export function afterCue(cues, id) {
  const i = cues.findIndex((c) => c.id === id);
  return cues[i + 1]?.id ?? id;
}

/** Переставить надпись перед другой (или в конец, если before нет). */
export function moveCue(cues, id, before) {
  if (id === before) return cues;
  const it = cues.find((c) => c.id === id);
  if (!it) return cues;
  const rest = cues.filter((c) => c !== it);
  const at = before ? rest.findIndex((c) => c.id === before) : -1;
  rest.splice(at < 0 ? rest.length : at, 0, it);
  return rest;
}

/** Начало имени файла ГМа: мир, дальше 128 бит случайности. */
export const filePrefix = (worldId) => `narrator-${worldId}-`;
/** Файл именно этого мира: мир «para» не берёт файл мира «para-test». */
export function isWorldFile(name, worldId) {
  const p = filePrefix(worldId);
  return name.startsWith(p) && /^[0-9a-f]{32}\.json$/.test(name.slice(p.length));
}

/** Файл ГМа: сценарии и свои виды. */
export function normalizeStore(d) {
  d = d && typeof d === "object" ? d : {};
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && typeof x.id === "string") : []);
  return {
    version: 1,
    scripts: list(d.scripts).map((s) => ({
      id: s.id, name: str(s.name, 80),
      cues: list(s.cues).map((c) => ({ id: c.id, shown: c.shown === true, ...normalizeCue(c) })),
    })),
    looks: list(d.looks).map((l) => {
      const { look, style, pos } = normalizeCue(l);
      return { id: l.id, name: str(l.name, 40), look, style, pos };
    }),
  };
}

const OLD_POS = { top: 14, middle: 50, bottom: 86, left: 4, center: 50, right: 96 };
/** История прежнего нарратора: каждая надпись — своя запись вида «Без подложки». */
export function migrateHistory(raw) {
  const out = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    const s = e?.style ?? {};
    const msgs = Array.isArray(e?.messages) ? e.messages : e?.text != null ? [e] : [];
    const width = num(s.maxWidth, 20, 100, 70);
    for (const m of msgs) {
      if (!str(m?.text).trim()) continue;
      let pos = null;
      if (m.position === "custom") pos = { x: num(m.posX, 0, 100, 50), y: num(m.posY, 0, 100, 50) };
      else if (typeof m.position === "string" && m.position !== "middle-center") {
        const [v, h] = m.position.split("-");
        const x = h === "left" ? 4 + width / 2 : h === "right" ? 96 - width / 2 : 50;
        pos = { x, y: OLD_POS[v] ?? 50 };
      }
      const anim = { typewriter: "type", "slide-top": "top", "slide-bottom": "bottom" };
      out.push(normalizeCue({
        look: "plain", text: m.text, pos, to: e.targets,
        hold: num(s.duration, 1, 600, "auto"),
        style: {
          font: s.font === "Alegreya" ? "" : s.font, width, align: s.align === "center" ? "" : s.align,
          size: Math.round(num(s.fontSize, 10, 200, 64) / 0.648), // 6 % высоты экрана в 1080 = 64,8 px
          color: s.color === "#ffffff" ? "" : s.color, outline: s.outline ? s.outlineColor : "",
          animIn: anim[s.animIn] ?? s.animIn, animOut: anim[s.animOut] ?? s.animOut,
        },
      }));
    }
  }
  return out;
}

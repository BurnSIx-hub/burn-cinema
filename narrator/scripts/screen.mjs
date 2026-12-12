/** Нарратор: сборка надписи и показ поверх экрана. Одна и та же сборка — на экране, в предпросмотре и в плитках. */

import { FREE, timing } from "./logic.mjs";
import { figure } from "./art.mjs";
import { dressFx, startFx } from "./fx.mjs";
import { buildSky, playSky, skyColors, unwindSky } from "./sky.mjs";

const PAPER = "modules/burn-cinema/narrator/assets/paper.webp";
/** Выше этой доли экрана текст не растёт, а мельчает. */
const LIMIT = { narrator: 0.5, titles: 0.3, line: 0.42, letter: 0.74, whisper: 0.8, plain: 0.9 };

const div = (cls, text) => {
  const el = document.createElement("div");
  el.className = cls;
  if (text != null) el.textContent = text;
  return el;
};

/** Текст по словам (или буквам): у каждого свой номер, задержку по нему считает CSS. */
function split(el, text, byLetter) {
  let n = 0;
  el.textContent = "";
  for (const part of text.split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s/.test(part)) { el.append(part); continue; }
    const w = document.createElement("span");
    w.className = "w";
    if (byLetter) for (const ch of part) {
      const s = document.createElement("span");
      s.className = "c"; s.textContent = ch; s.style.setProperty("--n", n++);
      w.append(s);
    } else { w.textContent = part; w.style.setProperty("--n", n++); }
    el.append(w);
  }
}

/**
 * @param {object} cue — приведённая надпись (normalizeCue)
 * @param {{play?: boolean}} [o] play — с анимацией появления
 */
export function buildItem(cue, { play = false } = {}) {
  const { look, style: s } = cue, t = timing(cue);
  const item = div(`ntr-item ntr-${look}`);
  const set = (k, v) => item.style.setProperty(k, v);
  set("--s", s.size / 100);

  const text = div("ntr-t");
  if (play && (t.step || t.anim === "sky")) split(text, cue.text, t.anim === "type" || t.anim === "sky"); else text.textContent = cue.text;
  if (s.fx) dressFx(text, s.fx);

  const cap = div("ntr-cap");
  if (look === "titles") item.append(div("ntr-bar ntr-b1"), div("ntr-bar ntr-b2"));
  else if (look !== "plain") item.append(div("ntr-shade"));
  if (look === "chapter") {
    const title = div("ntr-title");
    if (cue.kick.trim()) title.append(div("ntr-kick", cue.kick));
    title.append(text, div("ntr-rule"));
    cap.append(buildSky(s), title);
    const [ac, hi] = skyColors(s.tone);
    set("--ac", ac); set("--hi", hi);
  } else if (look === "line") {
    if (cue.img) {
      const img = document.createElement("img");
      img.className = "ntr-who"; img.alt = "";
      item.append(img);
      item.ready = figure(cue.img).then(async (f) => {
        if (!f) { img.remove(); item.classList.add("ntr-alone"); return; }
        img.classList.toggle("ntr-box", f.box);
        img.src = f.url;
        try { await img.decode(); } catch { /* покажется, когда загрузится */ }
      });
    } else item.classList.add("ntr-alone");
    if (cue.name.trim()) cap.append(div("ntr-name", cue.name));
    cap.append(text);
  } else cap.append(text);
  if (look === "titles") item.querySelector(".ntr-b2").append(cap); else item.append(cap);

  if (s.font) set("--font", `"${s.font}", serif`);
  if (s.color) set("--ink", s.color);
  if (s.outline) { set("--line", s.outline); item.classList.add("ntr-outlined"); }
  if (s.align) set("--align", s.align);
  if (s.width && look !== "line" && look !== "letter") set("--w", `${s.width}%`);
  if (cue.pos) { set("--x", `${cue.pos.x}%`); set("--y", `${cue.pos.y}%`); }

  if (play && t.anim !== "instant") {
    item.classList.add("ntr-play", `ntr-in-${t.anim}`);
    set("--lead", `${t.lead}ms`); set("--step", `${t.step}ms`); set("--dur", `${t.dur}ms`);
  }
  return item;
}

/** Вписать в экран: длинный текст мельчает, сдвинутая надпись не уходит за край. Звать, когда item уже в документе. */
export function fitItem(item, cue) {
  const H = item.clientHeight, W = item.clientWidth;
  if (!H || !W) return;
  const text = item.querySelector(".ntr-t"), cap = item.querySelector(".ntr-cap");
  // Название главы — две-три строки под рисунком; совсем длинному разрешаем дойти до низа экрана
  const tall = cue.look !== "chapter" ? () => text.offsetHeight > H * LIMIT[cue.look]
    : (f) => (f > 0.6 && text.offsetHeight > H * 0.13 * cue.style.size / 100) || cap.offsetTop + text.parentElement.offsetTop + text.parentElement.offsetHeight > H * 0.95;
  for (let f = 1; f > 0.25 && (tall(f) || text.scrollWidth > text.clientWidth + 1); f -= 0.05) {
    item.style.setProperty("--f", (f - 0.05).toFixed(2));
  }
  const play = item.classList.contains("ntr-play");
  if (cue.look === "chapter" && play) playSky(item);
  if (cue.style.fx && cue.text.trim()) item.fx = startFx(text, { fx: cue.style.fx, power: cue.style.power / 100, appear: play ? timing(cue).appear / 1000 : 0 });
  if (!FREE.has(cue.look) || !cue.pos) return;
  const clamp = (v, half) => (half >= 49 ? 50 : Math.min(99 - half, Math.max(1 + half, v)));
  item.style.setProperty("--x", `${clamp(cue.pos.x, cap.offsetWidth / W * 50)}%`);
  item.style.setProperty("--y", `${clamp(cue.pos.y, cap.offsetHeight / H * 50)}%`);
}

/* ───────────── Экран ───────────── */

let run = 0; // новая надпись или «Убрать» отменяют ту, что ещё ждёт картинку

function overlay() {
  let el = document.getElementById("narrator-text-overlay");
  if (!el) {
    el = div("");
    el.id = "narrator-text-overlay";
    // У ГМа надпись лежит под окнами: иначе она закроет и само окно нарратора.
    if (game.user.isGM) el.classList.add("ntr-gm");
    document.body.append(el);
  }
  return el;
}

function leave(item, ms) {
  if (item.leaving) return;
  item.leaving = true;
  clearTimeout(item.timer);
  const out = item.dataset.out;
  if (out === "instant") { item.remove(); return; }
  const fx = !!item.fx;
  if (fx) ms = item.fx.leave(ms);
  const move = { scale: "scale(.82)", top: "translateY(-6cqh)", bottom: "translateY(6cqh)" }[out];
  if (move) item.querySelector(".ntr-cap")?.animate([{}, { transform: move }], { duration: ms, easing: "ease-in", fill: "forwards" });
  const sky = out === "fade" && item.classList.contains("ntr-chapter");
  if (sky) unwindSky(item, ms); // подложка ждёт, пока смотаются линии
  const a = item.animate(sky || fx ? [{}, { opacity: 1, offset: item.fx?.keep ?? 0.4 }, { opacity: 0 }] : [{}, { opacity: 0 }], { duration: ms, easing: "ease-in", fill: "forwards" });
  a.onfinish = a.oncancel = () => item.remove();
}

/** Без шрифта текст вписался бы в экран по чужим размерам. */
function fontsFor(cue) {
  const list = [cue.style.font || ({ letter: "Caveat" }[cue.look] ?? "Alegreya"), cue.style.fx === "runes" && "Narrator Runes"].filter(Boolean);
  return Promise.all(list.map((f) => document.fonts.load(`20px "${f}"`, `${cue.text}ᚠ`))).catch(() => {});
}

const loaded = (src) => { const i = new Image(); i.src = src; return i.decode().catch(() => {}); };

/**
 * @param {object} cue — приведённая надпись
 * @param {{rest?: number|null}} [o] rest — игрок вернулся посреди показа: сразу целиком, ещё столько мс (null — пока не уберут)
 */
export async function showCue(cue, o = {}) {
  const late = "rest" in o;
  const mine = cue.over ? run : ++run;
  const item = buildItem(cue, { play: !late });
  item.dataset.out = cue.style.animOut;
  const wait = [item.ready, cue.look === "letter" && loaded(PAPER), fontsFor(cue)].filter(Boolean);
  if (wait.length) await Promise.race([Promise.all(wait), new Promise((ok) => setTimeout(ok, 1500))]);
  if (mine !== run) return;
  const root = overlay();
  if (!cue.over) for (const el of [...root.children]) leave(el, 350);
  root.append(item);
  fitItem(item, cue);
  const ms = late ? (o.rest ?? Infinity) : timing(cue).total;
  if (ms < 2 ** 31) item.timer = setTimeout(() => leave(item, 900), ms);
}

export function hideAll() {
  run++;
  for (const el of [...(document.getElementById("narrator-text-overlay")?.children ?? [])]) leave(el, 600);
}

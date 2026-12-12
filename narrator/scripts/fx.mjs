/**
 * Нарратор: эффекты на тексте. Текст остаётся обычным текстом: одни эффекты — SVG-фильтр поверх него,
 * другие двигают и подменяют буквы. Поэтому они ложатся на любой вид, шрифт и появление.
 *
 * У каждого эффекта: fps — как часто меняется картинка, letters — нужны ли отдельные буквы,
 * svg(em) — фильтр (размеры в долях кегля), frame(s) — кадр. В кадр приходят:
 *   t — секунды от начала, p — сила (1 — обычная), in — насколько ещё идёт появление (1…0),
 *   out — насколько ушла (0…1), em — кегль в px, n — узлы фильтра по имени, units — буквы.
 */

const RUNES = "ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ";
const MAX_LETTERS = 700; // длиннее — работаем словами, а не буквами

const rnd = (a = 1, b = 0) => b + Math.random() * (a - b);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const set = (node, o) => { for (const k in o) node.setAttribute(k, typeof o[k] === "number" ? +o[k].toFixed(4) : o[k]); };

/** Всплески: то тихо, то сорвалось. Возвращает силу срыва сейчас, 0…1. */
function bursts(s, quiet, loud) {
  const b = s.burst ??= { at: s.t + rnd(quiet[0], quiet[0] / 2), end: 0, k: 0 };
  if (s.t >= b.at) { b.end = s.t + rnd(loud[1], loud[0]); b.at = b.end + rnd(quiet[1], quiet[0]) / Math.sqrt(s.p); b.k = rnd(1, 0.45); }
  return Math.max(s.t < b.end ? b.k : 0, s.in, s.out);
}

/* Кусочки фильтров */
const noise = (n, fx, fy, oct = 1) => `<feTurbulence data-n="${n}" type="fractalNoise" baseFrequency="${fx} ${fy}" numOctaves="${oct}" seed="1"/>`;
/** Шум как карта сдвига: таблицы для x и y, 0.5 — стоять на месте. */
const map = (x, y, out, type = "table") => `<feColorMatrix values="2.6 0 0 0 -.8  0 2.6 0 0 -.8  0 0 1 0 0  0 0 0 0 1"/><feComponentTransfer result="${out}"><feFuncR type="${type}" tableValues="${x}"/><feFuncG type="${type}" tableValues="${y}"/></feComponentTransfer>`;
const shift = (n, src, by, out) => `<feDisplacementMap data-n="${n}" in="${src}" in2="${by}" scale="0" xChannelSelector="R" yChannelSelector="G" result="${out}"/>`;
/** Одноцветный силуэт букв. */
const tint = (src, [r, g, b], out, a = 1) => `<feColorMatrix in="${src}" values="0 0 0 0 ${r}  0 0 0 0 ${g}  0 0 0 0 ${b}  0 0 0 ${a} 0" result="${out}"/>`;
const merge = (...list) => `<feMerge>${list.map((x) => `<feMergeNode in="${x}"/>`).join("")}</feMerge>`;
/** Шум как прозрачность: чем больше порог в кадре, тем меньше остаётся. */
const grain = (n, out) => `<feColorMatrix data-n="${n}" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1 0 0 0 0" result="${out}"/>`;
const cut = (node, k, th) => set(node, { values: `0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  ${k} 0 0 0 ${(-k * th).toFixed(3)}` });

const FX = {
  /** Строки рвутся в стороны, цвет расслаивается. */
  glitch: {
    fps: 20,
    svg: (em) => `${noise("band", 0.0001, 2.2 / em)}${map("0 0 .2 .5 .5 .5 .5 .5 .8 1 1", ".5 .5", "m", "discrete")}${shift("cut", "SourceGraphic", "m", "d")}
      ${noise("block", 0.5 / em, 4 / em)}${map("0 .5 .5 .5 .5 .5 .5 1", ".2 .5 .5 .5 .5 .5 .8", "mb", "discrete")}${shift("crush", "d", "mb", "d2")}
      ${tint("d2", [0.08, 0.9, 1], "c0")}<feOffset data-n="c" result="c"/>${tint("d2", [1, 0.1, 0.28], "r0")}<feOffset data-n="r" result="r"/>${merge("c", "r", "d2")}`,
    frame(s) {
      const e = bursts(s, [0.9, 2.6], [0.12, 0.42]), k = e * s.p, { n, em } = s;
      const g = (0.018 + (e ? rnd(0.11, 0.03) * k : 0)) * em;
      set(n.c, { dx: -g, dy: e ? rnd(0.03, -0.03) * k * em : 0 }); set(n.r, { dx: g * rnd(1.2, 0.7), dy: 0 });
      if (e) { set(n.band, { seed: Math.floor(rnd(900)), baseFrequency: `0.0001 ${rnd(3.4, 1.1) / em}` }); set(n.block, { seed: Math.floor(rnd(900)) }); }
      set(n.cut, { scale: e ? rnd(1.5, 0.35) * k * em : 0 });
      set(n.crush, { scale: e > 0.5 ? rnd(0.7, 0) * k * em : 0 });
    },
  },

  /** Плохой приём: строчная рябь, снег, ползущая полоса. */
  static: {
    fps: 24,
    svg: (em) => `${noise("line", 0.0001, Math.min(0.5, 12 / em))}${map("0 1", ".5 .5", "ml")}${shift("jit", "SourceGraphic", "ml", "a")}
      ${noise("tear", 0.0001, 5 / em)}${map("0 1", ".5 .5", "mt")}${shift("roll", "SourceGraphic", "mt", "b0")}
      <feFlood data-n="bar" flood-color="#fff" result="bar"/><feComposite in="b0" in2="bar" operator="in" result="b"/><feComposite in="a" in2="bar" operator="out" result="a1"/>${merge("a1", "b")}<feGaussianBlur stdDeviation="0" result="sig"/>
      ${noise("snow", 0.35, 0.9)}${grain("eat", "holes")}<feComposite in="sig" in2="holes" operator="in" result="txt"/>
      <feMorphology in="SourceAlpha" operator="dilate" radius="${em * 0.12}"/><feGaussianBlur stdDeviation="${em * 0.32}" result="near"/>
      ${noise("dash", 1.4 / em, 0.8)}${grain("spark", "sp")}<feFlood data-n="ink" flood-color="currentColor" flood-opacity=".6"/><feComposite in2="sp" operator="in"/><feComposite in2="near" operator="in" result="hiss"/>${merge("txt", "hiss")}`,
    frame(s) {
      const e = bursts(s, [1.6, 4], [0.15, 0.5]), { n, em, p } = s;
      for (const k of ["line", "tear", "snow", "dash"]) set(n[k], { seed: Math.floor(rnd(900)) });
      set(n.jit, { scale: (0.035 + e * rnd(0.8, 0.2)) * p * em });
      const period = 3.4, y = ((s.t % period) / period) * (s.h + 3 * em) - 1.6 * em;
      set(n.bar, { x: -s.mx, y, width: s.w + 2 * s.mx, height: em * 0.42 });
      set(n.roll, { scale: 0.9 * p * em });
      cut(n.eat, 9, clamp(0.3 + 0.07 * p + e * 0.16 + s.out * 0.3, 0, 0.9));
      cut(n.spark, 12, clamp(0.68 - 0.045 * p - e * 0.1, 0.42, 1));
    },
  },

  /** Письмена сами переводятся на понятный язык, и то одна, то другая буква срывается обратно. */
  runes: {
    fps: 15, letters: true,
    begin(s) {
      s.units.forEach((u, i) => {
        u.real = u.el.textContent; u.until = 0;
        u.from = s.appear * (0.15 + 0.85 * i / s.units.length) + rnd(1.1, 0.35);
        u.gone = Math.random();
      });
    },
    frame(s) {
      const slip = 0.0035 * s.p * s.p;
      const swap = [], again = Math.min(0.55, 60 / s.units.length); // длинный текст рябит реже, зато не тормозит
      for (const u of s.units) {
        if (Math.random() < slip) u.until = s.t + rnd(0.75, 0.2);
        const alien = (s.in > 0 && s.t < u.from) || s.t < u.until || s.out * 1.5 > u.gone;
        if (alien && !u.alien) u.w = u.el.offsetWidth; // подменённая буква держит своё место: строка не прыгает
        if (alien !== !!u.alien || (alien && Math.random() < again)) swap.push(u);
        u.was = !!u.alien; u.alien = alien;
      }
      for (const u of swap) {
        u.el.textContent = u.alien ? [...u.real].map((c) => (/[\p{L}\p{N}]/u.test(c) ? pick([...RUNES]) : c)).join("") : u.real;
        if (u.was === u.alien) continue;
        u.el.classList.toggle("ntr-rune", u.alien);
        u.el.style.width = u.alien ? `${(u.w / s.em / 0.86).toFixed(3)}em` : "";
      }
    },
  },

  /** Каждая буква трясётся сама по себе. */
  tremble: {
    fps: 22, letters: true,
    frame(s) {
      const e = bursts(s, [1.2, 3.2], [0.25, 0.8]), a = (0.026 + 0.05 * e) * s.p;
      for (const { el } of s.units) {
        el.style.translate = `${rnd(a, -a).toFixed(3)}em ${rnd(a, -a).toFixed(3)}em`;
        el.style.rotate = `${rnd(a * 80, -a * 80).toFixed(2)}deg`;
      }
    },
  },

  /** Сквозь толщу воды. */
  water: {
    fps: 60,
    svg: (em) => `${noise("wave", 0.3 / em, 1.1 / em, 2)}<feOffset data-n="flow" result="f"/>${map("0 1", ".18 .82", "m")}${shift("bend", "SourceGraphic", "m", "d")}
      <feGaussianBlur data-n="soft" in="d" stdDeviation="0" result="s"/>${tint("d", [0.55, 0.86, 1], "g0", 0.5)}<feOffset data-n="glint" result="g"/>${merge("g", "s")}`,
    frame(s) {
      const { n, em, t, p } = s, e = Math.max(s.in, s.out);
      set(n.flow, { dx: Math.sin(t * 0.31) * 2.2 * em, dy: Math.sin(t * 0.43 + 1) * 1.5 * em });
      set(n.bend, { scale: (0.27 + 0.05 * Math.sin(t * 1.3) + e * 0.6) * p * em });
      set(n.soft, { stdDeviation: (0.006 + 0.008 * (1 + Math.sin(t * 0.9)) + e * 0.05) * p * em });
      set(n.glint, { dx: Math.sin(t * 0.8) * 0.035 * p * em, dy: -0.03 * p * em });
    },
  },

  /** В глазах двоится. */
  double: {
    fps: 60,
    svg: (em) => `<feGaussianBlur data-n="blur" in="SourceGraphic" stdDeviation="${em * 0.012}" result="b"/>
      <feColorMatrix data-n="fa" in="b" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 .5 0"/><feOffset data-n="a" result="a"/>
      <feColorMatrix data-n="fc" in="b" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 .4 0"/><feOffset data-n="c" result="c"/>
      <feGaussianBlur data-n="core" in="SourceGraphic" stdDeviation="0" result="s"/>${merge("a", "c", "s")}`,
    frame(s) {
      const { n, em, t, p } = s, e = Math.max(s.in, s.out), beat = Math.max(0, Math.sin(t * 2.3)) ** 6; // раз в ~2,7 с качнуло
      const r = (0.13 + 0.07 * Math.sin(t * 0.7) + 0.12 * beat + e * 0.5) * p * em;
      set(n.a, { dx: Math.cos(t * 0.9) * r, dy: Math.sin(t * 1.17) * r * 0.45 });
      set(n.c, { dx: -Math.cos(t * 0.83) * r, dy: -Math.sin(t * 1.02) * r * 0.45 });
      set(n.blur, { stdDeviation: (0.014 + 0.03 * beat + e * 0.05) * p * em });
      set(n.core, { stdDeviation: (0.004 + 0.018 * beat + e * 0.03) * p * em });
    },
  },

  /** Умирающая вывеска: свечение, провалы, отдельные буквы гаснут. Чаще трёх раз в секунду весь текст не мигает. */
  flicker: {
    fps: 24, letters: true,
    svg: (em) => `<feGaussianBlur in="SourceGraphic" stdDeviation="${em * 0.05}" result="g1"/><feGaussianBlur in="SourceGraphic" stdDeviation="${em * 0.22}" result="g2"/>${merge("g2", "g2", "g1", "SourceGraphic")}
      <feComponentTransfer><feFuncA data-n="lamp" type="linear" slope="1"/></feComponentTransfer>`,
    begin(s) { for (const u of s.units) { u.bad = Math.random() < 0.13 * s.p; u.on = 1; u.next = rnd(1.5); } },
    frame(s) {
      const L = s.lamp ??= { next: rnd(1.6, 0.6), end: 0, low: 1 };
      if (s.t > L.next) { L.end = s.t + rnd(0.16, 0.05); L.low = clamp(rnd(0.75, 0.25) / s.p, 0.1, 0.85); L.next = s.t + Math.max(0.34, rnd(2.6, 0.34) / s.p); }
      set(s.n.lamp, { slope: (s.t < L.end ? L.low : rnd(1, 0.93)) * (1 - s.out * 0.5) });
      for (const u of s.units) {
        if (!u.bad && !s.out) { if (u.on !== 1) u.el.style.opacity = u.on = 1; continue; }
        if (s.t < u.next && !s.out) continue;
        u.on = u.on > 0.5 || Math.random() < s.out ? rnd(0.22, 0.05) : 1;
        u.next = s.t + (u.on === 1 ? rnd(1.8, 0.15) : rnd(0.5, 0.06));
        u.el.style.opacity = u.on.toFixed(2);
      }
    },
  },

  /** Текст собирается из праха, осыпается, а уходя рассыпается совсем. */
  dust: {
    fps: 30, slowOut: 1.6,
    svg: (em) => `${noise("n1", Math.min(0.6, 7 / em), Math.min(0.6, 7 / em), 2)}${grain("eat", "keep")}<feComposite in="SourceGraphic" in2="keep" operator="in" result="body"/>
      ${noise("n2", Math.min(0.7, 11 / em), Math.min(0.7, 11 / em))}${map("0 1", "0 1", "m")}${shift("fly", "SourceGraphic", "m", "f0")}<feOffset data-n="wind" result="f1"/>
      ${noise("n3", Math.min(0.85, 16 / em), Math.min(0.85, 16 / em))}${grain("sparse", "few")}<feComposite in="f1" in2="few" operator="in" result="sand"/>${merge("sand", "body")}`,
    frame(s) {
      const { n, em, t, p } = s, e = Math.max(s.in, s.out);
      const nibble = 0.31 + (0.035 + 0.02 * Math.sin(t * 0.9)) * p;
      cut(n.eat, 8, nibble + (0.86 - nibble) * e ** 0.8);
      set(n.fly, { scale: (0.55 + 0.12 * Math.sin(t * 1.7) + e * 2.6) * p * em });
      set(n.wind, { dx: (0.12 + 0.05 * Math.sin(t * 1.1) + s.out * 1.1 - s.in * 0.5) * em, dy: -(0.05 + s.out * 0.35) * em });
      set(n.n3, { seed: Math.floor(t * 7) % 900 });
      cut(n.sparse, 9, 0.63 - 0.03 * p - 0.1 * Math.sin(e * Math.PI) + (e > 0.75 ? (e - 0.75) * 1.4 : 0));
    },
  },

  /** С букв медленно течёт. */
  drip: {
    fps: 30, below: 2.6,
    svg: (em) => `${noise("col", 4 / em, 0.0001)}${map(".5 .5", ".5 .5 .5 .5 .5 .5 .42 .3 .16 .04 0", "m")}
      ${["SourceGraphic", "u1", "u2", "u3", "u4"].map((src, i) => `${shift(`d${i}`, src, "m", `s${i}`)}<feMerge result="u${i + 1}"><feMergeNode in="s${i}"/><feMergeNode in="${src}"/></feMerge>`).join("")}
      <feGaussianBlur in="u5" stdDeviation="${em * 0.016}"/><feComponentTransfer><feFuncA type="linear" slope="3" intercept="-1.05"/></feComponentTransfer><feColorMatrix values=".66 0 0 0 0 0 .66 0 0 0 0 0 .66 0 0 0 0 0 .92 0"/><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>`,
    frame(s) {
      const grow = 1 - Math.exp(-s.t / 3.2), room = s.h > 2 * s.em ? 0.42 : 1; // под строкой ещё строка — течёт короче
      const len = ((0.12 + 0.75 * grow) * room + 1.6 * s.out) * s.p * s.em; // самый длинный потёк
      for (let i = 0; i < 5; i++) set(s.n[`d${i}`], { scale: len / 15.5 * 2 ** i });
    },
  },
};

export const hasFx = (id) => id in FX;

/** Разложить текст на буквы, если эффекту они нужны. До вписывания в экран: от этого зависит перенос строк. */
export function dressFx(text, id) {
  if (!FX[id]?.letters) return;
  const whole = [...text.textContent].length > MAX_LETTERS;
  const wrap = (cls, s) => { const el = document.createElement("span"); el.className = cls; el.append(s); return el; };
  const letters = (s) => (whole ? [wrap("g", s)] : [...s].map((c) => wrap("g", c)));
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT), nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentNode !== text) { node.replaceWith(...letters(node.data)); continue; }
    node.replaceWith(...node.data.split(/(\s+)/).filter(Boolean).map((part) => {
      if (/^\s/.test(part)) return part;
      const w = wrap("gw", ""); w.append(...letters(part)); return w;
    }));
  }
}

let uid = 0;

/**
 * Запустить эффект на тексте, который уже стоит в документе. Останавливается сам, когда текст убрали.
 * @param {HTMLElement} text
 * @param {{fx: string, power?: number, appear?: number}} o appear — за сколько секунд текст появляется, 0 — уже на месте
 * @returns {{leave(ms: number): number, stop(): void}} leave — начать уход, вернёт его длительность
 */
export function startFx(text, { fx, power = 1, appear = 0 }) {
  const def = FX[fx], s = { p: power, appear, t: 0, in: 0, out: 0 };
  let svg = null, dead = false, size = "", leaveAt = null, leaveFor = 1;

  const build = () => {
    s.em = parseFloat(getComputedStyle(text).fontSize) || 16;
    s.w = text.offsetWidth; s.h = text.offsetHeight;
    size = `${s.em} ${s.w} ${s.h}`;
    if (!def.svg) return;
    s.mx = 1.6 * s.em; s.my = 1.2 * s.em;
    const id = `ntr-fx-${++uid}`, old = svg, css = getComputedStyle(text);
    // Тень букв рвалась и текла бы вместе с ними: снимаем её и кладём заново под готовую картинку
    s.shade ??= css.textShadow !== "none";
    text.style.textShadow = "none";
    svg = document.createElement("div");
    svg.className = "ntr-fx-def";
    svg.style.color = css.color;
    svg.innerHTML = `<svg width="0" height="0"><filter id="${id}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB"
      x="${-s.mx}" y="${-s.my}" width="${s.w + 2 * s.mx}" height="${s.h + (def.below ?? 1.2) * s.em + s.my}">${def.svg(s.em)}</filter></svg>`;
    s.n = Object.fromEntries([...svg.querySelectorAll("[data-n]")].map((x) => [x.dataset.n, x]));
    text.after(svg);
    text.style.filter = `url("#${id}")${s.shade ? " drop-shadow(0 .03em .07em rgba(5, 6, 12, .85))" : ""}`;
    old?.remove();
  };
  const stop = () => { dead = true; svg?.remove(); text.style.filter = text.style.textShadow = ""; };

  build();
  if (def.letters) s.units = [...text.querySelectorAll(".g")].map((el) => ({ el }));
  def.begin?.(s);
  if (calm()) { // без движения: застывший лёгкий след эффекта
    s.p = Math.min(power, 0.6); s.burst = { at: Infinity, end: 0, k: 0 }; s.t = 4;
    if (def.svg) def.frame(s);
    return { leave: (ms) => ms, stop };
  }

  const t0 = performance.now();
  let last = -1, checked = 0;
  const tick = (now) => {
    if (dead) return;
    if (!text.isConnected) { stop(); return; }
    requestAnimationFrame(tick);
    const t = Math.max(0, now - t0) / 1000;
    if (t - last < 0.94 / def.fps) return;
    last = s.t = t;
    s.in = appear ? clamp(1 - (t - appear * 0.8) / (appear * 0.2 + 0.35)) : 0;
    s.out = leaveAt === null ? 0 : clamp((now - leaveAt) / leaveFor);
    if (t - checked > 0.5) { // окно растянули — пересобрать под новый размер
      checked = t;
      if (size !== `${parseFloat(getComputedStyle(text).fontSize)} ${text.offsetWidth} ${text.offsetHeight}`) build();
    }
    def.frame(s);
  };
  tick(t0);
  return {
    leave(ms) { leaveAt = performance.now(); leaveFor = ms * (def.slowOut ?? 1); return leaveFor; },
    stop,
  };
}

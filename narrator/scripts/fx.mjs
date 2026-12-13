/**
 * Нарратор: эффекты на тексте. Текст остаётся обычным текстом: одни эффекты — SVG-фильтр поверх него,
 * другие двигают и перекрывают буквы. Поэтому они ложатся на любой вид, шрифт и появление.
 *
 * У каждого эффекта: fps — как часто меняется картинка, letters — нужны ли отдельные буквы,
 * svg(em, lite) — фильтр (размеры в долях кегля, lite — см. heavy), side и below — сколько кеглей ему нужно сбоку и снизу,
 * begin(s) — перед первым кадром, frame(s) — кадр, end(s) — убрать за собой, out(ms) — сколько длится уход,
 * keep — какую долю ухода подложка ещё держится. В кадр приходят:
 *   t — секунды от начала, p — сила (1 — обычная), in — насколько ещё идёт появление (1…0),
 *   out — насколько ушла (0…1), em — кегль в px, n — узлы фильтра по имени, units — буквы,
 *   built — номер сборки: сменился — размеры текста другие, still — кадр один: анимации отключены.
 */

const RUNES = "ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ";
const LETTER = /[\p{L}\p{N}]/u;
const MAX_LETTERS = 700; // длиннее — работаем словами, а не буквами

let uid = 0;
const rnd = (a = 1, b = 0) => b + Math.random() * (a - b);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/**
 * Насколько облегчить фильтр: 0 — полный, 1 — больше миллиона точек, 2 — почти весь экран. Firefox медленно считает блик,
 * утолщение и размытие поверх сдвига: на большом мониторе выходило 8–27 кадров в секунду. В других браузерах всегда 0.
 */
const heavy = (w, h) => {
  const area = w * h * devicePixelRatio ** 2;
  return !globalThis.CSS?.supports?.("-moz-appearance", "none") || area < 1e6 ? 0 : area < 1.2e6 ? 1 : 2;
};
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

/** Где на самом деле лежат чернила букв: уменьшенный в k раз оттиск текста с полями pad и рамки букв на нём. */
function imprint({ text, em, w, h }) {
  const k = Math.min(1, 48 / em), pad = Math.ceil(em * k);
  // Меряем по неподвижной копии вне листа: сам текст ещё появляется, а письмо к тому же лежит под углом
  const still = text.cloneNode(true);
  still.querySelector(".ntr-runs")?.remove();
  for (const el of [still, ...still.querySelectorAll("*")]) el.style.animation = "none";
  const { width, fontFamily, fontSize, lineHeight, letterSpacing, textAlign, padding } = getComputedStyle(text);
  Object.assign(still.style, { position: "absolute", left: 0, top: 0, visibility: "hidden", width, margin: 0, filter: "none", fontFamily, fontSize, lineHeight, letterSpacing, textAlign, padding });
  (text.closest(".ntr-item") ?? text.parentElement).append(still);
  const home = still.getBoundingClientRect(), zoom = home.width / still.offsetWidth || 1, css = getComputedStyle(still);
  const cv = document.createElement("canvas");
  cv.width = Math.ceil(w * k) + 2 * pad; cv.height = Math.ceil(h * k) + 2 * pad;
  const c = cv.getContext("2d", { willReadFrequently: true });
  c.font = `${css.fontStyle} ${css.fontWeight} ${em * k}px ${css.fontFamily}`;
  const rise = c.measureText("x").fontBoundingBoxAscent, boxes = [], range = document.createRange();
  const walker = document.createTreeWalker(still, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { data } = walker.currentNode;
    let i = 0;
    for (const ch of data) {
      range.setStart(walker.currentNode, i); range.setEnd(walker.currentNode, i += ch.length);
      if (/\s/.test(ch)) continue;
      const r = range.getBoundingClientRect();
      const x = (r.left - home.left) / zoom * k + pad, y = (r.top - home.top) / zoom * k + pad;
      c.fillText(ch, x, y + rise);
      boxes.push([x, y, r.width / zoom * k, r.height / zoom * k]);
    }
  }
  still.remove();
  const W = cv.width, H = cv.height, px = c.getImageData(0, 0, W, H).data;
  return { W, H, k, pad, boxes, ink: (x, y) => px[(y * W + x) * 4 + 3] > 110 };
}

/* ───────────── Потёки ───────────── */

/** Откуда может капать: нижние края штрихов у каждой буквы, в px от угла текста, и сколько под ними места до следующей строки. */
function undersides(s) {
  const { W, H, k, pad, boxes, ink } = imprint(s), { em } = s;
  const spots = [], near = Math.max(1, Math.round(em * k * 0.05));
  boxes.forEach(([bx, by, bw, bh], n) => {
    const x0 = Math.max(0, Math.floor(bx)), x1 = Math.min(W - 1, Math.ceil(bx + bw)), low = [];
    for (let x = x0; x <= x1; x++) {
      let y = Math.min(H - 1, Math.round(by + bh));
      while (y > by && !ink(x, y)) y--;
      low.push(y > by ? y : -1);
    }
    for (let i = 0; i < low.length; i++) { // ровная нижняя кромка — одно место, посередине
      const y = low[i];
      let j = i;
      while (j + 1 < low.length && Math.abs(low[j + 1] - y) <= 1) j++;
      const side = Math.max(-1, ...low.slice(Math.max(0, i - near), i), ...low.slice(j + 1, j + 1 + near));
      if (y > 0 && side <= y && j - i >= near * 0.6) {
        const x = x0 + Math.round(i + (j - i) * rnd(0.72, 0.28));
        let room = 3;
        while (y + room < H && !ink(Math.min(W - 1, x), y + room)) room++;
        spots.push({ x: (x - pad) / k, y: (y - pad) / k, n: n / boxes.length, room: y + room >= H ? Infinity : room / k, foot: y > by + bh * 0.6 });
      }
      i = j;
    }
  });
  return spots;
}

/** Расставить струйки: много набухших капель, часть стекает, и лишь несколько тянутся далеко. */
function bleed(s) {
  const { text, em, p } = s, NS = "http://www.w3.org/2000/svg";
  text.querySelector(".ntr-runs")?.remove();
  if (getComputedStyle(text).position === "static") text.style.position = "relative";
  const svg = document.createElementNS(NS, "svg"), deep = `ntr-run-${++uid}`;
  svg.setAttribute("class", "ntr-runs");
  svg.innerHTML = `<linearGradient id="${deep}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor"/><stop offset=".5" stop-color="color-mix(in srgb, currentColor 78%, #1c0005)"/></linearGradient>`;
  const spots = undersides(s).sort(() => Math.random() - 0.5), runs = [], want = Math.ceil(clamp(spots.length * 0.13, 2, 14) * p);
  const few = Math.min(0.5 + 0.3 * p, 30 * p / spots.length); // на длинном тексте реже: его ещё читать
  let far = 0;
  for (const o of spots) {
    if (runs.length >= 90) break;
    if (runs.some((r) => Math.abs(r.x - o.x) < em * 0.11 && Math.abs(r.y - o.y) < em * 0.5)) continue;
    const long = far < want && o.foot && o.room > em && !runs.some((r) => r.long && Math.abs(r.x - o.x) < em * 0.55 && Math.abs(r.y - o.y) < em);
    const dice = Math.random();
    if (!long && dice > few) continue;
    if (long) far++;
    const len = (long ? rnd(1.5, 0.65) : dice < few * 0.4 ? rnd(0.5, 0.16) : rnd(0.11, 0.03)) * p ** 0.7 * em;
    const path = svg.appendChild(document.createElementNS(NS, "path"));
    path.setAttribute("fill", `url(#${deep})`);
    const r = { ...o, path, long, r: (long ? rnd(0.043, 0.028) : rnd(0.032, 0.019)) * p ** 0.25 * em, len: Math.min(len, o.room * 0.82), wave: rnd(6.3), bend: rnd(0.02, -0.02) * em, quick: rnd(1.3, 0.5) };
    r.from = s.appear * (0.35 + 0.65 * o.n) + (long ? rnd(0.9) : rnd(2.6)) - (s.appear ? 0 : 3);
    r.slow = long ? rnd(3.4, 2.3) : rnd(2.4, 1.4); // за сколько секунд проходит две трети пути
    r.next = r.from + r.slow * 3 + rnd(4, 0.5);
    runs.push(r);
  }
  text.append(svg);
  runs.built = s.built;
  return runs;
}

const ease = (v) => v * v * (3 - 2 * v);

/** Одна струйка в этот миг: тонкий след, сверху раструб, внизу капля. */
function flow(s, r) {
  const { em, t } = s;
  const swell = ease(clamp((t - r.from) / 0.7));
  if (!swell) return;
  // Течёт не останавливаясь: плавно тронулась и чем дальше, тем медленнее
  const go = Math.max(0, t - r.from - 0.2);
  const y = r.len * (1 - Math.exp(-go * go / (go + 0.7) / r.slow));
  // Дошедшая струйка живёт дальше: по ней сбегает новая капля, дотягивается до конца и срывается
  let bead = null, fall = null;
  if (r.long && t > r.next) {
    const way = 1.1 * r.quick + 0.5, v = (t - r.next) / way;
    if (v < 1) bead = y * v ** 1.6;
    else {
      const d = t - r.next - way;
      if (d < 0.75) fall = { y: y + 5.2 * em * d * d, k: 1 - d / 0.75, d };
      else r.next = t + rnd(7, 2.2);
    }
  }
  const head = r.r * (r.long ? 1.5 : 1.25) * (1 - 0.2 * clamp(y / (em * 1.6))) * (0.35 + 0.65 * swell) * (fall ? 1 - 0.18 * Math.sin(Math.PI * fall.k) : 1);
  const end = y + head * 1.15, trail = r.r * 0.62 * swell, half = [];
  const at = (v) => r.x + (r.bend * Math.sin(v / em * 3.1 + r.wave) - r.bend * Math.sin(r.wave)) * clamp(v / (em * 0.3));
  const step = Math.max(head * 0.34, em * 0.018);
  for (let v = -em * 0.035; v < end; v += step) {
    const q = end - v; // до низа капли
    let w = trail * (1 + 0.16 * Math.sin(v / em * 11 + r.wave * 3)) + r.r * 1.1 * swell * Math.exp(-Math.max(0, v) / (em * 0.035));
    if (bead !== null) w += r.r * 0.75 * ease(clamp(bead / (em * 0.15))) * Math.exp(-(((v - bead) / (r.r * (v > bead ? 1.3 : 3.2))) ** 2));
    if (q < head) w = Math.min(Math.max(w, head), Math.sqrt(Math.max(0, 1 - (1 - q / head) ** 2)) * head);
    else w = Math.max(w, trail + (head - trail) * Math.exp(-(((q - head) / (head * 2.1)) ** 2)));
    half.push([at(v), r.y + v, w]);
  }
  half.push([at(end), r.y + end, 0]);
  const f = (n) => n.toFixed(2), side = (k) => half.map(([x, v, w]) => `${f(x + k * w)} ${f(v)}`);
  let d = `M${side(-1).join("L")}L${side(1).reverse().join("L")}Z`;
  if (fall) {
    const R = r.r * 1.15 * Math.min(1, fall.k * 2.2), x = at(end), b = r.y + fall.y + end - y, tail = R * (2 + 7 * fall.d);
    d += `M${f(x)} ${f(b - tail)}Q${f(x + R * 0.5)} ${f(b - R * 1.7)} ${f(x + R)} ${f(b - R)}A${f(R)} ${f(R)} 0 1 1 ${f(x - R)} ${f(b - R)}Q${f(x - R * 0.5)} ${f(b - R * 1.7)} ${f(x)} ${f(b - tail)}Z`;
  }
  r.path.setAttribute("d", d);
}

/* ───────────── Распад ───────────── */

const LIFE = 0.45; // доля ухода, которую крупинка проводит в полёте

/** Холст для крупинок поверх текста и сами крупинки: каждая помнит своё место в букве. */
function grind(s) {
  const { text, em } = s, { W, H, k, pad, ink } = imprint(s);
  s.dust?.cv.remove();
  const cv = document.createElement("canvas"), side = 3.4 * em, top = 2.2 * em;
  const w = s.w + 2 * side, h = s.h + 2 * top, q = Math.min(devicePixelRatio || 1, Math.sqrt(5e6 / (w * h)));
  cv.className = "ntr-grains";
  cv.width = Math.round(w * q); cv.height = Math.round(h * q);
  Object.assign(cv.style, { left: `${text.offsetLeft - side}px`, top: `${text.offsetTop - top}px`, width: `${w}px`, height: `${h}px` });
  text.after(cv);
  const spots = [], edge = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W - 1; x++) if (ink(x, y)) {
    const o = [(x + 0.5 - pad) / k, (y + 0.5 - pad) / k];
    spots.push(o);
    if (!ink(x + 1, y) || (y && !ink(x, y - 1))) edge.push(o); // отсюда ветер срывает
  }
  const many = Math.min(5200, spots.length * 1.4), grains = [], span = s.w + 4.8 * em;
  for (let i = 0; i < many; i++) {
    const [x, y] = pick(spots), g = newGrain(x + rnd(0.5, -0.5) / k, y + rnd(0.5, -0.5) / k, em);
    g.at = (1 - LIFE) * clamp((s.w + 2.4 * em - x + rnd(0.7, -0.7) * em) / span);
    g.life = LIFE * rnd(1, 0.55);
    grains.push(g);
  }
  const ctx = cv.getContext("2d");
  ctx.setTransform(q, 0, 0, q, side * q, top * q);
  const [cr, cg, cb] = getComputedStyle(text).color.match(/[\d.]+/g).map(Number), light = cr + cg + cb > 380;
  const tone = (m, to) => `rgb(${[cr, cg, cb].map((c) => Math.round(c + (to - c) * m)).join()})`;
  return { cv, ctx, grains, edge, loose: [], owed: 0, built: s.built, side, top, inks: [tone(0, 0), light ? tone(0.28, 40) : tone(0.22, 190), light ? tone(0.12, 255) : tone(0.35, 0)] };
}

/** Крупинка: пыль или, изредка, чешуйка покрупнее, которая кувыркается. */
function newGrain(x, y, em) {
  const flake = Math.random() < 0.1;
  return { x, y, flake, size: Math.max(0.9, (flake ? rnd(0.05, 0.026) : 0.011 + 0.02 * Math.random() ** 2) * em), far: rnd(1.25, 0.45), lift: rnd(0.75, -0.1), ink: Math.floor(rnd(3)), turn: rnd(6.3), spin: rnd(9, -9) };
}

/** Крупинка после доли полёта v: её тянет ветер, а соседние закручивает вместе — выходят пряди, а не каша. */
function speck({ ctx, inks }, g, v, alpha, t, em) {
  const X = g.x / em, Y = g.y / em, go = em * v ** 1.5;
  const sway = Math.sin(X * 0.9 + Y * 1.7 + t * 0.8 + v * 2.4), heave = Math.sin(X * 1.6 - Y * 1.1 - t * 0.6 + v * 3.1);
  const x = g.x + go * (2.5 * g.far + 0.55 * sway * v), y = g.y + go * (-0.75 * g.lift + 0.62 * heave + 0.28 * sway);
  ctx.globalAlpha = alpha; ctx.fillStyle = inks[g.ink];
  const z = g.size * (1 - 0.45 * v);
  if (!g.flake) { ctx.fillRect(x - z / 2, y - z / 2, z, z); return; }
  const a = g.turn + g.spin * v, c = Math.cos(a) * z, n = Math.sin(a) * z, flat = 0.25 + 0.75 * Math.abs(Math.cos(a * 1.7));
  ctx.beginPath();
  ctx.moveTo(x + c, y + n); ctx.lineTo(x - n * flat, y + c * flat);
  ctx.lineTo(x - c * 0.8, y - n * 0.8); ctx.lineTo(x + n * flat * 0.6, y - c * flat * 0.6);
  ctx.fill();
}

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
    svg: (em, lite) => `${noise("line", 0.0001, Math.min(0.5, 12 / em))}${map("0 1", ".5 .5", "ml")}${shift("jit", "SourceGraphic", "ml", "a")}
      ${noise("tear", 0.0001, 5 / em)}${map("0 1", ".5 .5", "mt")}${shift("roll", "SourceGraphic", "mt", "b0")}
      <feFlood data-n="bar" flood-color="#fff" result="bar"/><feComposite in="b0" in2="bar" operator="in" result="b"/><feComposite in="a" in2="bar" operator="out" result="a1"/>${merge("a1", "b")}<feGaussianBlur stdDeviation="0" result="sig"/>
      ${noise("snow", 0.35, 0.9)}${grain("eat", "holes")}<feComposite in="sig" in2="holes" operator="in" result="txt"/>
      ${lite ? [[-0.4, 0], [0.4, 0], [-0.18, -0.2], [0.18, 0.2], [0.2, -0.34], [-0.2, 0.34]].map(([x, y], i) => `<feOffset in="SourceAlpha" dx="${em * x}" dy="${em * y}" result="o${i}"/>`).join("") + merge("o0", "o1", "o2", "o3", "o4", "o5").replace("<feMerge>", '<feMerge result="near">')
    : `<feMorphology in="SourceAlpha" operator="dilate" radius="${em * 0.12}"/><feGaussianBlur stdDeviation="${em * 0.32}" result="near"/>`}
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

  /**
   * Письмена сами переводятся на понятный язык, и то одна, то другая буква срывается обратно.
   * Буква остаётся на месте и только прозрачнеет, руны проступают поверх неё: строка не прыгает, а смена плавная (CSS).
   */
  runes: {
    fps: 30, letters: true, out: (ms) => (ms < 500 ? ms * 2 : Math.max(1300, ms)),
    begin(s) {
      s.units = s.units.filter(({ el }) => LETTER.test(el.textContent));
      s.text.classList.toggle("ntr-many", s.units.length > 260);
      s.units.forEach((u, i) => {
        u.real = u.el.textContent; u.until = 0;
        u.from = s.appear * (0.15 + 0.85 * i / s.units.length) + rnd(1.7, 0.7);
        u.gone = Math.random();
      });
    },
    frame(s) {
      const slip = 0.0009 * s.p * s.p, slow = Math.max(1, s.units.length / 150); // длинный текст переливается реже, зато не тормозит
      for (const u of s.units) {
        if (!u.alien && Math.random() < slip) u.until = s.t + rnd(1.9, 0.8);
        const alien = (s.appear && s.t < u.from) || s.t < u.until || s.out * 1.8 > u.gone;
        if (alien && (!u.alien || s.t > u.turn)) { // новая руна проступает, прежняя тает
          u.side = u.side === "a" ? "b" : "a"; u.turn = s.t + rnd(1, 0.4) * slow;
          u.el.dataset[u.side] = [...u.real].map((c) => (LETTER.test(c) ? pick(RUNES) : c)).join("");
          u.el.className = `g ntr-rune ntr-rune-${u.side}`;
        } else if (!alien && u.alien) u.el.className = "g ntr-told";
        u.alien = alien;
      }
    },
  },

  /** Каждая буква дрожит сама по себе, а по строке пробегает озноб. */
  tremble: {
    fps: 60, letters: true,
    begin(s) {
      const most = s.text.textContent.length > MAX_LETTERS ? 90 : 220; // в длинном тексте дрожат не все: двигать всё сразу тяжело
      s.units = s.units.filter(() => Math.random() < most / s.units.length);
      s.k = 0;
      for (const u of s.units) Object.assign(u, { a: rnd(6.3), b: rnd(6.3), c: rnd(6.3), fa: rnd(40, 28), fb: rnd(62, 48) });
    },
    frame(s) {
      const { t, p } = s, e = bursts(s, [1.2, 3.2], [0.35, 0.9]), dt = Math.min(0.1, t - (s.then ?? t));
      s.then = t;
      s.k += (e - s.k) * (1 - Math.exp(-dt * 9)); // озноб нарастает и отпускает, а не включается
      s.units.forEach(({ el, a, b, c, fa, fb }, i) => {
        const run = (0.5 + 0.5 * Math.sin(t * 2.6 - i * 0.42)) ** 2, k = (0.014 + 0.017 * run + 0.05 * s.k * (0.45 + 0.55 * run)) * p;
        const x = Math.sin(t * fa + a) + 0.55 * Math.sin(t * fb + b), y = Math.sin(t * fb * 0.83 + c) + 0.55 * Math.sin(t * fa * 1.21 + b);
        el.style.translate = `${(x * k * 0.75).toFixed(4)}em ${(y * k * 0.75).toFixed(4)}em`;
        el.style.rotate = `${(Math.sin(t * fa * 0.9 + c) * k * 75).toFixed(2)}deg`;
      });
    },
  },

  /** Сквозь толщу воды. */
  water: {
    fps: 60,
    svg: (em, lite) => `${noise("wave", 0.3 / em, 1.1 / em, 2)}<feOffset data-n="flow" result="f"/>${map("0 1", ".18 .82", "m")}${shift("bend", "SourceGraphic", "m", "d")}
      ${lite ? "" : `<feGaussianBlur data-n="soft" in="d" stdDeviation="0" result="s"/>`}${tint("d", [0.55, 0.86, 1], "g0", 0.5)}<feOffset data-n="glint" result="g"/>${merge("g", lite ? "d" : "s")}`,
    frame(s) {
      const { n, em, t, p } = s, e = Math.max(s.in, s.out);
      set(n.flow, { dx: Math.sin(t * 0.31) * 2.2 * em, dy: Math.sin(t * 0.43 + 1) * 1.5 * em });
      set(n.bend, { scale: (0.27 + 0.05 * Math.sin(t * 1.3) + e * 0.6) * p * em });
      if (n.soft) set(n.soft, { stdDeviation: (0.006 + 0.008 * (1 + Math.sin(t * 0.9)) + e * 0.05) * p * em });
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

  /** Прах: ветер приносит крупинки, из них складываются буквы, потом понемногу осыпаются, а уходя рассыпаются совсем. */
  dust: {
    fps: 60, side: 3.2, out: (ms) => (ms < 500 ? ms * 2 : Math.max(2000, ms * 2.2)), keep: 0.72,
    svg: (em) => `${noise("chip", Math.min(0.5, 9 / em), Math.min(0.5, 9 / em), 2)}<feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1 0 0 0 0" result="n"/>
      ${noise("tongue", 0.9 / em, 1.3 / em)}<feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 1 0 0 0" result="n2"/><feComposite in="n" in2="n2" operator="arithmetic" k2=".7" k3=".3" result="nn"/>
      <feFlood data-n="wall" flood-color="#fff"/><feGaussianBlur stdDeviation="${em} 0" result="k"/>
      <feComposite data-n="bite" in="k" in2="nn" operator="arithmetic" k2="9" k3="9" result="keep"/><feComposite in="SourceGraphic" in2="keep" operator="in"/>`,
    begin(s) { s.lead = parseFloat(getComputedStyle(s.text).getPropertyValue("--lead")) / 1000 || 0; },
    frame(s) {
      const { n, em, t, p } = s;
      if (s.dust?.built !== s.built) { s.dust = grind(s); s.was = null; }
      const D = s.dust, { ctx } = D, dt = Math.min(0.1, t - (s.then ?? t));
      s.then = t;
      // e: 0 — текст цел, 1 — весь улетел. Край распада идёт справа налево, собирается всё в обратную сторону
      const e = Math.max(s.appear ? 1 - clamp((t - s.lead) / Math.max(1.1, s.appear - s.lead + 0.5)) : 0, s.out);
      const x = s.w + 2.4 * em - clamp(e / (1 - LIFE)) * (s.w + 4.8 * em);
      const nib = 0.25 + (0.03 + 0.06 * (1 - Math.exp(-t / 6))) * p, was = `${x.toFixed(1)} ${nib.toFixed(3)}`;
      if (was !== s.was) { // пока текст просто стоит, фильтр не пересчитываем
        s.was = was;
        set(n.wall, { x: -s.mx - 6 * em, y: -s.my, width: Math.max(0.01, x + s.mx + 6.9 * em), height: s.h + 4 * em });
        set(n.bite, { k4: -9 * (1 + nib) });
      }
      ctx.clearRect(-D.side, -D.top, s.w + 2 * D.side, s.h + 2 * D.top);
      if (s.still) { // застывший миг: несколько крупинок уже в воздухе
        for (const g of D.grains.slice(0, D.grains.length * 0.07 * p)) speck(D, g, rnd(0.5, 0.1), 0.8, t, em);
        return;
      }
      if (e > 0 && e < 1) for (const g of D.grains) {
        const v = (e - g.at) / g.life;
        if (v > 0 && v < 1) speck(D, g, v, v < 0.5 ? 1 : 2 - 2 * v, t, em);
      }
      // Понемногу осыпается всё время
      if (e < 0.3 && D.edge.length) for (D.owed += dt * Math.min(150, 18 + D.edge.length / 30) * p; D.owed > 1; D.owed--) {
        const [gx, gy] = pick(D.edge);
        if (gx < x - em) D.loose.push(Object.assign(newGrain(gx, gy, em), { t0: t, live: rnd(2.8, 1.5) }));
      }
      D.loose = D.loose.filter((g) => t - g.t0 < g.live);
      for (const g of D.loose) { const v = (t - g.t0) / g.live; speck(D, g, v, Math.min(1, v * 9) * (v < 0.4 ? 1 : (1 - v) / 0.6), g.t0, em); }
      ctx.globalAlpha = 1;
    },
    end(s) { s.dust?.cv.remove(); },
  },

  /** С букв течёт: тяжёлая капля набухает под буквой и тянет за собой струйку. Вся надпись мокрая и блестит. */
  drip: {
    fps: 60, below: 3,
    svg: (em, lite, fine = clamp(em / 80, 0.4)) => `<feGaussianBlur in="SourceAlpha" stdDeviation="${em * 0.016}"/><feComponentTransfer result="goo"><feFuncA type="linear" slope="6" intercept="-2.6"/></feComponentTransfer>
      <feMerge result="S"><feMergeNode in="goo"/><feMergeNode in="SourceAlpha"/></feMerge>
      <feFlood flood-color="currentColor"/><feComposite in2="S" operator="in" result="ink"/>
      ${lite > 1 ? "" : `${noise("pool", 1.5 / em, 0.8 / em, 2)}<feColorMatrix values="0 0 0 0 .04  0 0 0 0 0  0 0 0 0 .02  ${1.7 * fine} 0 0 0 ${-0.62 * fine}"/><feComposite in2="S" operator="in" result="dark"/>`}
      <feOffset in="S" dx="${em * -0.014}" dy="${em * -0.03}"/><feGaussianBlur stdDeviation="${em * 0.022}" result="up"/><feFlood flood-color="#140004" flood-opacity="${0.35 + 0.43 * fine}"/><feComposite in2="S" operator="in"/><feComposite in2="up" operator="out" result="rim"/>
      ${lite ? `<feGaussianBlur in="S" stdDeviation="${em * 0.024}" result="hill"/><feOffset in="hill" dx="${em * 0.011}" dy="${em * 0.017}" result="lo"/><feOffset in="hill" dx="${em * -0.011}" dy="${em * -0.017}"/><feComposite in2="lo" operator="arithmetic" k2="1.5" k3="-1.5" k4=".3"/><feComponentTransfer result="lit"><feFuncA type="table" tableValues="0 0 0 .04 .22 .64 1 1 .8 .43 .2"/></feComponentTransfer><feFlood flood-color="#fff2ee"/><feComposite in2="lit" operator="in"/><feComposite in2="S" operator="in" result="gloss"/>`
    : `<feGaussianBlur in="S" stdDeviation="${em * 0.024}" result="hill"/><feTurbulence type="fractalNoise" baseFrequency="${5 / em} ${3 / em}" numOctaves="1" seed="4"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 1 0 0 0"/><feComposite in="hill" operator="arithmetic" k1=".7" k2=".62" result="wet"/>
      <feSpecularLighting in="wet" surfaceScale="${em * 0.075}" specularConstant="1.15" specularExponent="38" lighting-color="#fff2ee" result="sp"><feDistantLight azimuth="238" elevation="42"/></feSpecularLighting><feComposite in="sp" in2="S" operator="in" result="gloss"/>`}
      ${merge("ink", "SourceGraphic", ...(lite > 1 ? [] : ["dark"]), "rim", "gloss")}`,
    frame(s) {
      if (s.built !== s.runs?.built) s.runs = bleed(s);
      for (const r of s.runs) flow(s, r);
    },
    end({ text }) { text.querySelector(".ntr-runs")?.remove(); },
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

/**
 * Запустить эффект на тексте, который уже стоит в документе. Останавливается сам, когда текст убрали.
 * @param {HTMLElement} text
 * @param {{fx: string, power?: number, appear?: number}} o appear — за сколько секунд текст появляется, 0 — уже на месте
 * @returns {{leave(ms: number): number, stop(): void, keep?: number}} leave — начать уход, вернёт его длительность;
 *   keep — какую долю ухода подложка ещё держится
 */
export function startFx(text, { fx, power = 1, appear = 0 }) {
  const def = FX[fx], s = { text, p: power, appear, t: 0, in: 0, out: 0, built: 0 };
  let svg = null, watch = null, dead = false, size = "", leaveAt = null, leaveFor = 1;

  const now = () => `${parseFloat(getComputedStyle(text).fontSize)} ${text.offsetWidth} ${text.offsetHeight}`;
  const build = () => {
    size = now();
    s.em = parseFloat(getComputedStyle(text).fontSize) || 16;
    s.w = text.offsetWidth; s.h = text.offsetHeight;
    s.built++;
    if (!def.svg) return;
    s.mx = (def.side ?? 1.6) * s.em; s.my = 1.2 * s.em;
    const id = `ntr-fx-${++uid}`, old = svg, css = getComputedStyle(text);
    // Тень букв рвалась и текла бы вместе с ними: снимаем её и кладём заново под готовую картинку
    s.shade ??= css.textShadow !== "none";
    text.style.textShadow = "none";
    svg = document.createElement("div");
    svg.className = "ntr-fx-def";
    svg.style.color = css.color;
    const fw = s.w + 2 * s.mx, fh = s.h + (def.below ?? 1.2) * s.em + s.my;
    svg.innerHTML = `<svg width="0" height="0"><filter id="${id}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB"
      x="${-s.mx}" y="${-s.my}" width="${fw}" height="${fh}">${def.svg(s.em, heavy(fw, fh))}</filter></svg>`;
    s.n = Object.fromEntries([...svg.querySelectorAll("[data-n]")].map((x) => [x.dataset.n, x]));
    text.after(svg);
    text.style.filter = `url("#${id}")${s.shade ? " drop-shadow(0 .03em .07em rgba(5, 6, 12, .85))" : ""}`;
    old?.remove();
  };
  const stop = () => { dead = true; watch?.disconnect(); def.end?.(s); svg?.remove(); text.style.filter = text.style.textShadow = ""; };

  build();
  if (def.letters) s.units = [...text.querySelectorAll(".g")].map((el) => ({ el }));
  def.begin?.(s);
  if (calm()) { // без движения: застывший лёгкий след эффекта
    s.still = true; s.p = Math.min(power, 0.6); s.appear = 0; s.burst = { at: Infinity, end: 0, k: 0 }; s.t = 4;
    if (def.svg) {
      def.frame(s);
      watch = new ResizeObserver(() => { if (size !== now()) { build(); def.frame(s); } });
      watch.observe(text);
    }
    return { leave: (ms) => ms, stop };
  }

  const t0 = performance.now();
  let last = -1, checked = 0;
  const tick = (at) => {
    if (dead) return;
    if (!text.isConnected) { stop(); return; }
    requestAnimationFrame(tick);
    const t = Math.max(0, at - t0) / 1000;
    if (t - last < 0.94 / def.fps) return;
    last = s.t = t;
    s.in = appear ? clamp(1 - (t - appear * 0.8) / (appear * 0.2 + 0.35)) : 0;
    s.out = leaveAt === null ? 0 : clamp((at - leaveAt) / leaveFor);
    if (t - checked > 0.5) { // окно растянули — пересобрать под новый размер
      checked = t;
      if (size !== now()) build();
    }
    def.frame(s);
  };
  tick(t0);
  return {
    leave(ms) { leaveAt = performance.now(); leaveFor = def.out?.(ms) ?? ms; return leaveFor; },
    keep: def.keep,
    stop,
  };
}

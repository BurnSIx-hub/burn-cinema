/** Нарратор: «небесная карта» над названием главы. Рисунок собирается кодом, картинок у него нет. */

const GOLD = "#d9bd82"; // пока Мастер не выбрал свой цвет

const SIGN = {
  star: ["M0-32 4.6-4.6 32 0 4.6 4.6 0 32-4.6 4.6-32 0-4.6-4.6Z", "M13-13 7.5-2 13 13 2 7.5-13 13-7.5 2-13-13-2-7.5Z"],
  wave: ["M-28 9C-25-14-9-28 9-25 22-22 26-9 19-2 13 4 4 0 6-7 7-11 12-11 13-8 16-13 11-18 4-17-8-15-12 0-3 8 5 15 18 14 28 8 22 22 8 29-5 27-19 25-27 18-28 9Z"],
  moon: ["M8-24A26 26 0 1 0 8 24 24.4 24.4 0 0 1 8-24Z", "M12-11 14.4-2.4 23 0 14.4 2.4 12 11 9.6 2.4 1 0 9.6-2.4Z"],
  sword: ["M0-32 4.2-25 3.4 9-3.4 9-4.2-25Z", "M-16 7C-9 12-5 9 0 9S9 12 16 7C15 14 9 14.5 3 13.5V23A3.8 3.8 0 1 1-3 23V13.5C-9 14.5-15 14-16 7Z"],
  none: [],
};

/* ───────────── Рисунок ───────────── */

const n2 = (v) => +v.toFixed(2);
/** Точка на окружности: угол от верха по часовой. */
const at = (r, deg) => { const t = deg * Math.PI / 180; return `${n2(Math.sin(t) * r)} ${n2(-Math.cos(t) * r)}`; };
const around = (n, f) => Array.from({ length: n }, (_, i) => f(i * 360 / n, i)).join("");
const sides = (f) => f(1) + f(-1);
/** Линия, которая вычерчивается: длина приведена к единице. */
const line = (cls, d, w, o = 1) => `<path class="${cls}" pathLength="1" d="${d}" fill="none" stroke="currentColor" stroke-width="${n2(w)}" stroke-linejoin="round" opacity="${o}"/>`;
const tick = (a, b, w, o) => `<path d="M${a}L${b}" stroke="currentColor" stroke-width="${w}" opacity="${o}"/>`;

const circle = (r, w, o, from) => [0, 180].map((a) => line("ln", `M${at(r, from + a)}A${r} ${r} 0 0 1 ${at(r, from + a + 179.9)}`, w, o)).join("");
const petal = (a, r0, r1, w) => `M${at(r0, a)}Q${at((r0 + r1) / 2, a - w)} ${at(r1, a)}Q${at((r0 + r1) / 2, a + w)} ${at(r0, a)}`;

const RING = `<svg class="ntr-ring" viewBox="-100 -100 200 200">
  <g data-turn="14">${circle(98, 1.36, 1, 0)}${circle(95, 0.6, 0.7, 90)}<g class="tk">${around(72, (a, i) => tick(at(i % 6 ? 91 : 88.5, a), at(93.4, a), i % 6 ? 0.6 : 1.1, i % 6 ? 0.6 : 1))}</g></g>
  <g data-turn="-11">${circle(84.5, 0.6, 0.8, 45)}${around(12, (a) => line("ln", petal(a, 62.5, 84, 11), 0.77))}${around(12, (a) => line("ln", petal(a + 15, 70, 84, 6), 0.51))}${circle(62, 1.02, 1, 20)}
    <g class="tk">${around(12, (a) => `<path d="M${at(88.2, a + 15)}L${at(86.5, a + 16.2)} ${at(84.8, a + 15)} ${at(86.5, a + 13.8)}Z" fill="currentColor"/>`)}</g></g>
  <g data-turn="9">${around(8, (a) => line("ln", `M${at(60, a)}Q${at(34, a + 33)} ${at(60, a + 90)}`, 0.68))}${circle(40.5, 1.1, 1, 200)}${circle(38, 0.51, 0.7, 110)}</g></svg>`;

const orbit = (r, a0, a1, w, o) => sides((m) => line("so", `M${at(r, (90 + a0) * m)}A${r} ${r} 0 0 ${m > 0 ? 1 : 0} ${at(r, (90 + a1) * m)}`, w, o));
/** Луна на орбите: lit — освещённая доля, 1 — полная. */
const moon = (x, r, lit) => sides((m) => {
  const q = n2(r * 0.78);
  return `<g class="mo" data-x="${x}" data-m="${m}"><circle cx="${x * m}" r="${r}" fill="#0e0d12" stroke="currentColor" stroke-width=".22"/>${lit === 1
    ? `<circle cx="${x * m}" r="${q}" fill="currentColor"/>`
    : `<path d="M${x * m} ${-q}A${q} ${q} 0 0 ${m > 0 ? 0 : 1} ${x * m} ${q}A${n2(r * lit * 1.6)} ${n2(r * 0.9)} 0 0 ${m > 0 ? 1 : 0} ${x * m} ${-q}Z" fill="currentColor"/>`}</g>`;
});
const star = (x, y, s) => {
  const c = n2(s * 0.2);
  return `<path class="st" data-x="${Math.abs(x)}" d="M${x} ${n2(y - s)}l${c} ${n2(s - c)} ${n2(s - c)} ${c} ${n2(c - s)} ${c} ${-c} ${n2(s - c)} ${-c} ${n2(c - s)} ${n2(c - s)} ${-c} ${n2(s - c)} ${-c}Z" fill="currentColor"/>`;
};
const STARS = [[[49, -34], [55, -27], [62, -32], [67, -22], [76, -26]], [[57, -11], [67, -5], [77, -12], [85, -6]], [[60, 9], [70, 14], [80, 9]]];

const SKY = `<svg class="ntr-sky" viewBox="-90 -50 180 100">
  ${orbit(35, -58, 24, 0.3, 0.75)}${orbit(50, -44, 14, 0.43, 1)}${orbit(51.2, -44, 14, 0.2, 0.6)}${orbit(68, -34, 16, 0.27, 0.75)}${orbit(86, -26, 14, 0.32, 0.8)}
  <g class="sk">${sides((m) => Array.from({ length: 41 }, (_, i) => { const a = (47 + i * 1.4) * m, big = i % 5 === 0; return tick(at(51.8, a), at(big ? 53.4 : 52.7, a), big ? 0.22 : 0.12, big ? 0.9 : 0.5); }).join(""))}</g>
  ${sides((m) => line("ax", `M${29 * m} 0H${88 * m}`, 0.2, 0.55))}
  ${moon(35, 1.9, 0.3)}${moon(50.5, 2.5, 0.62)}${moon(68, 3.1, 1)}
  ${sides((m) => STARS.map((c) => `<path class="cl" pathLength="1" data-x="${c[0][0]}" d="M${c.map(([x, y]) => `${x * m} ${y}`).join("L")}" fill="none" stroke="currentColor" stroke-width=".2" opacity=".6"/>${c.map(([x, y], i) => star(x * m, y, i % 2 ? 1.5 : 1.05)).join("")}`).join(""))}</svg>`;

/** Круги повернулись навстречу, луны проплыли по орбитам: k от 0 до 1. */
function turn(art, k) {
  for (const g of art.querySelectorAll("[data-turn]")) g.setAttribute("transform", `rotate(${(g.dataset.turn * k).toFixed(3)})`);
  for (const g of art.querySelectorAll(".mo")) g.setAttribute("transform", `rotate(${(g.dataset.m * (5 - 10 * k)).toFixed(3)})`);
}

/** Рисунок со знаком из оформления надписи; цвет линий приходит переменными --ac и --hi. */
export function buildSky({ sign }) {
  const art = document.createElement("div");
  art.className = "ntr-art";
  art.innerHTML = `<div class="ntr-halo"></div>${SKY}${RING}<svg class="ntr-sign" viewBox="-34 -34 68 68">${SIGN[sign].map((d) => `${line("sd", d, 1.5)}<path class="sf" d="${d}" fill="currentColor"/>`).join("")}</svg>`;
  turn(art, 1);
  return art;
}

/** Цвет линий и цвет, которым они вспыхивают, пока вычерчиваются: тот же оттенок, но почти белый. */
export function skyColors(tone) {
  const ac = tone || GOLD, [r, g, b] = [1, 3, 5].map((i) => parseInt(ac.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const hue = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [ac, `hsl(${Math.round(hue * 60)}, ${Math.round(Math.min(1, d * 3) * 100)}%, 93%)`]; // по размаху каналов: у почти белого и чёрного оттенка нет
}
/** Один знак — для кнопки в окне. */
export const signIcon = (sign) => (SIGN[sign].length ? `<svg viewBox="-34 -34 68 68" inert>${SIGN[sign].map((d) => `<path d="${d}" fill="currentColor"/>`).join("")}</svg>` : "");

/* ───────────── Движение ───────────── */

const SOFT = "cubic-bezier(.45, .05, .2, 1)";
/** Запуск анимаций внутри надписи: с какой секунды и сколько секунд. */
const player = (item) => (what, frames, from, dur, { easing = SOFT, step = 0, fill = "both" } = {}) =>
  (typeof what === "string" ? [...item.querySelectorAll(what)] : what).forEach((el, i) =>
    el.animate(frames, { delay: (from + i * step) * 1000, duration: dur * 1000, easing, fill }));
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Рисунок вычерчивается от круга к краям, буквы названия проступают от середины.
 * Звать, когда надпись уже в документе: порядок букв зависит от того, где они встали.
 */
export function playSky(item) {
  const art = item.querySelector(".ntr-art"), play = player(item);
  const letters = [...item.querySelectorAll(".ntr-in-sky .c")], ink = item.querySelector(".ntr-t");
  if (calm()) {
    play([art], [{ opacity: 0 }, { opacity: 1 }], 0.3, 1.2);
    if (item.matches(".ntr-in-sky")) play([ink], [{ opacity: 0 }, { opacity: 1 }], 0.8, 1.2);
    return;
  }
  const draw = [{ strokeDasharray: "0 1", stroke: "var(--hi)" }, { strokeDasharray: "1 0", stroke: "var(--hi)", offset: 0.7 }, { strokeDasharray: "1 0", stroke: "var(--ac)" }];
  const trace = [{ strokeDasharray: "0 1" }, { strokeDasharray: "1 0" }];
  const show = [{ opacity: 0 }, {}];
  play(".ntr-halo", [{ opacity: 0 }, { opacity: 1, offset: 0.45 }, {}], 0.5, 2.8, { easing: "ease-in-out" });
  // Круг: от внешнего кольца к середине
  play("[data-turn='14'] .ln", draw, 0.15, 1.7);
  play("[data-turn='-11'] .ln", draw, 0.45, 1.5, { step: 0.018 });
  play("[data-turn='9'] .ln", draw, 0.8, 1.4, { step: 0.03 });
  play("[data-turn='14'] .tk path", show, 0.4, 0.5, { step: 0.011 });
  play("[data-turn='-11'] .tk path", show, 1.3, 0.6, { step: 0.04 });
  play(".sd", trace, 1.05, 1.1, { step: 0.12 });
  play(".sf", show, 1.75, 0.8);
  play(".ntr-sign", [{ filter: "drop-shadow(0 0 0 transparent)" }, { filter: "drop-shadow(0 0 calc(var(--u) * 2.2) var(--ac))", offset: 0.4 }, {}], 1.6, 1.8, { easing: "ease-in-out" });
  // Небо: от круга к краям
  item.querySelectorAll(".so").forEach((el, i) => play([el], draw, 0.9 + (i >> 1) * 0.16, 1.2));
  play(".ax", trace, 0.9, 1.3);
  play(".sk", show, 1.5, 0.8);
  for (const el of item.querySelectorAll(".mo")) play([el], show, 1.05 + el.dataset.x * 0.0065, 0.6);
  for (const el of item.querySelectorAll(".cl")) play([el], trace, 1.5 + el.dataset.x * 0.0034, 1.1);
  item.querySelectorAll(".st").forEach((el, i) => {
    const from = 1.35 + el.dataset.x * 0.0075 + (i % 3) * 0.07;
    play([el], [{ opacity: 0, transform: "scale(0)" }, { opacity: 1, transform: "scale(1.7)", offset: 0.45 }, {}], from, 0.7, { easing: "ease-out" });
    if (i % 4 === 1) play([el], [{}, { opacity: 0.35 }, {}], from + 1 + (i * 7 % 10) * 0.12, 1, { easing: "ease-in-out", fill: "none" }); // мерцают
  });
  // Название
  if (letters.length) {
    const box = item.getBoundingClientRect(), mid = box.left + box.width / 2, half = ink.getBoundingClientRect().width / 2 || 1;
    const lead = parseFloat(item.style.getPropertyValue("--lead")) / 1000, dur = parseFloat(item.style.getPropertyValue("--dur")) / 1000;
    const ks = letters.map((el) => { const r = el.getBoundingClientRect(); return (r.left + r.width / 2 - mid) / half; });
    letters.forEach((el, i) => play([el], [
      { opacity: 0, transform: `translateX(calc(var(--u) * ${n2(ks[i] * 3.2)}))`, filter: "blur(calc(var(--u) * .9))", color: "var(--hi)" },
      { opacity: 1, filter: "blur(0)", offset: 0.6 }, { opacity: 1, transform: "none", filter: "blur(0)" },
    ], lead + Math.min(1, Math.abs(ks[i])) * dur * 0.23, dur * 0.77, { easing: "cubic-bezier(.2, .6, .2, 1)" }));
  }
  // Поворот — атрибутом, по кадрам: так линии перечерчиваются и остаются гладкими. Через 14 с всё уже стоит.
  const t0 = performance.now();
  const step = () => {
    const t = (performance.now() - t0) / 1000;
    if (!item.isConnected) return;
    turn(art, t < 14 ? 1 - Math.exp(-t / 2.4) : 1);
    if (t < 14) requestAnimationFrame(step);
  };
  step();
}

/** Линии сматываются, название тает. Саму надпись гасит экран. */
export function unwindSky(item, ms) {
  if (calm()) return;
  const play = player(item), s = ms / 1000, o = { easing: "ease-in", fill: "forwards" };
  play(".ln, .so, .cl", [{ strokeDasharray: "1 0", strokeDashoffset: 0 }, { strokeDasharray: "0 1", strokeDashoffset: -1 }], 0, s * 0.85, o);
  play(".st, .mo, .sk, .ax, .tk", [{}, { opacity: 0 }], 0, s * 0.55, o);
  play(".ntr-sign, .ntr-halo", [{}, { opacity: 0 }], s * 0.1, s * 0.65, o);
  play(".ntr-title", [{}, { opacity: 0, filter: "blur(calc(var(--u) * .7))" }], s * 0.1, s * 0.6, o);
}

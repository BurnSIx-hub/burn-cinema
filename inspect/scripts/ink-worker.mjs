/**
 * 🔥 Дневник находок — художник: кусочек карты → набросок чернилами с акварельной
 * заливкой. Работает в отдельном потоке: рисунок считается сотню миллисекунд, и
 * карта с перелистыванием от этого дёргались бы.
 *
 * Запрос: {id, spec, frames, size, out, seed, zoom} — spec из sketchOf, адреса уже
 * полные; frames — кадры видео по номеру слоя (сам поток видео открыть не может).
 * Или {id, pin, w, h, pad} — состарить вложенное письмо.
 * Ответ: {id, blob}; blob пуст — рисовать нечего.
 */

const images = new Map(); // src → {job, area}: соседние находки обычно с одной карты
const ROOM = 60e6;        // сколько точек держать раскрытыми: карта 8000 × 6000 — это 48 млн

function load(src) {
  const had = images.get(src);
  images.delete(src);
  const it = had ?? { area: 0 };
  it.job ??= fetch(src).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(r.status)))).then((b) => createImageBitmap(b))
    .then((bmp) => { it.area = bmp.width * bmp.height; return bmp; }).catch(() => null);
  images.set(src, it);
  return it.job;
}

/** Отпустить давние картинки. */
async function trim() {
  let sum = 0;
  for (const [src, it] of [...images].reverse()) {
    sum += it.area;
    if (sum <= ROOM) continue;
    images.delete(src);
    (await it.job)?.close();
  }
}

/** Полотно двери: доски, две полосы железа и кольцо. */
function drawDoor(g, [x1, y1, x2, y2], S, grid) {
  const len = Math.hypot(x2 - x1, y2 - y1) * S, th = Math.max(0.16 * grid * S, 8), line = Math.max(1.5, S / 190);
  g.save();
  g.translate(x1 * S, y1 * S);
  g.rotate(Math.atan2(y2 - y1, x2 - x1));
  g.fillStyle = "#764a26";
  g.strokeStyle = "#160c06";
  g.lineWidth = line * 1.4;
  g.fillRect(0, -th / 2, len, th);
  g.strokeRect(0, -th / 2, len, th);
  g.strokeStyle = "#261409";
  g.lineWidth = line;
  for (const f of [1 / 3, 2 / 3]) { g.beginPath(); g.moveTo(2, th * (f - 0.5)); g.lineTo(len - 2, th * (f - 0.5)); g.stroke(); }
  g.fillStyle = "#46464a";
  for (const f of [0.2, 0.8]) { g.fillRect(len * f - th * 0.16, -th * 0.6, th * 0.32, th * 1.2); g.strokeRect(len * f - th * 0.16, -th * 0.6, th * 0.32, th * 1.2); }
  g.restore();
}

/** Сложить слои квадрата; zoom приближает середину. null — ни одна картинка не открылась. */
async function compose({ layers, grid }, frames, S, zoom) {
  const cv = new OffscreenCanvas(S, S), g = cv.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.translate(S / 2, S / 2);
  g.scale(zoom, zoom);
  g.translate(-S / 2, -S / 2);
  let drawn = 0;
  for (const [i, l] of layers.entries()) {
    if (l.door) { if (drawn) drawDoor(g, l.door, S, grid); continue; }
    const bmp = frames?.[i] ?? (await load(l.src));
    if (!bmp) continue;
    const ax = l.ax ?? 0, ay = l.ay ?? 0;
    let w = l.w * S, h = l.h * S;
    const px = l.x * S + w * ax, py = l.y * S + h * ay;
    if (l.fit) { const k = Math.min(w / bmp.width, h / bmp.height); w = bmp.width * k; h = bmp.height * k; }
    g.save();
    g.globalAlpha = l.a ?? 1;
    g.translate(px, py);
    g.rotate(((l.r ?? 0) * Math.PI) / 180);
    g.scale(l.sx ?? 1, l.sy ?? 1);
    g.drawImage(bmp, -w * ax, -h * ay, w, h);
    g.restore();
    drawn++;
  }
  return drawn ? cv : null;
}

function inkSketch(cv, seed) {
  const W = cv.width, H = cv.height, g = cv.getContext("2d");
  const src = g.getImageData(0, 0, W, H), d = src.data, n = W * H, u = W / 760;
  const L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = (d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11) / 255;
  // карты тёмные: растягиваем яркость
  const hist = new Uint32Array(256); for (const v of L) hist[v * 255 | 0]++; const q = (p) => { let s = 0, i = 0; while (i < 255 && (s += hist[i]) < n * p) i++; return i / 255 }; const lo = q(.015), hi = Math.max(lo + .12, q(.985));
  for (let i = 0; i < n; i++) L[i] = Math.min(1, Math.max(0, (L[i] - lo) / (hi - lo)));
  const box = (a, r) => { const t = new Float32Array(n), o = new Float32Array(n), k = 1 / (2 * r + 1);
    for (let y = 0; y < H; y++) { let s = 0; const b = y * W; for (let x = -r; x <= r; x++) s += a[b + Math.min(W - 1, Math.max(0, x))]; for (let x = 0; x < W; x++) { t[b + x] = s * k; s += a[b + Math.min(W - 1, x + r + 1)] - a[b + Math.max(0, x - r)] } }
    for (let x = 0; x < W; x++) { let s = 0; for (let y = -r; y <= r; y++) s += t[Math.min(H - 1, Math.max(0, y)) * W + x]; for (let y = 0; y < H; y++) { o[y * W + x] = s * k; s += t[Math.min(H - 1, y + r + 1) * W + x] - t[Math.max(0, y - r) * W + x] } } return o };
  const blur = (a, r) => box(box(box(a, r), r), r);
  // гладкий шум
  const rnd = (x, y) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + seed * 1274126177; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296 };
  const vn = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), f = x - xi, e = y - yi, s = f * f * (3 - 2 * f), t = e * e * (3 - 2 * e); return (rnd(xi, yi) * (1 - s) + rnd(xi + 1, yi) * s) * (1 - t) + (rnd(xi, yi + 1) * (1 - s) + rnd(xi + 1, yi + 1) * s) * t };
  const fbm = (x, y) => vn(x, y) * .5 + vn(x * 2.1, y * 2.1) * .3 + vn(x * 4.3, y * 4.3) * .2;
  const R = (v) => Math.max(1, Math.round(v * u)), a1 = blur(L, R(1.3)), a2 = blur(L, R(3.4)), tone = blur(L, R(5)), soft = blur(L, R(26));
  const ch = [0, 1, 2].map((c) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = d[i * 4 + c] / 255; return blur(a, R(6)) });
  const st = (a, b, v) => { v = Math.min(1, Math.max(0, (v - a) / (b - a))); return v * v * (3 - 2 * v) };
  // Цвет бумаги примешиваем сразу, будто краска ложится поверх неё: смешивание
  // стилем пришлось бы считать в каждой полосе летящего листа
  const PAPER = [0.82, 0.7, 0.51], INK = [38, 22, 12], out = g.createImageData(W, H), o = out.data;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, X = x / u, Y = y / u, wob = fbm(X / 34, Y / 34), press = fbm(X / 70 + 9, Y / 70);
    // контур: тёмная сторона перепада; нажим пера гуляет
    const near0 = 1 - Math.min(1, Math.hypot(X - 380, Y - H / u / 2) / 420), e = a2[i] - a1[i], line = st(.016 + .022 * press + .012 * (1 - near0), .05 + .03 * press + .02 * (1 - near0), e);
    // штриховка в тени: косая, в глубокой тени крест-накрест
    const t = tone[i] * .7 + (tone[i] - soft[i]) * .9 + .16, w = (wob - .5) * 16, h1 = Math.abs(((X + Y + w) / 7.2) % 1 - .5) * 2, h2 = Math.abs(((X - Y * .82 + w + 4000) / 8.4) % 1 - .5) * 2;
    const br = st(.22, .5, fbm(X / 16 + 40, Y / 16)), k1 = st(.40, .10, t), k2 = st(.17, .02, t);
    const hatch = Math.max(st(1 - .5 * k1 - .02, 1, h1) * st(0, .25, k1) * .72, st(1 - .5 * k2, 1, h2) * st(0, .3, k2) * .66) * (.45 + .55 * br);
    // рисунок к краям сходит на нет: сперва краска, потом и чернила
    const nx = Math.abs(X - 380) / 380, ny = Math.abs(Y - H / u / 2) / (H / u / 2), rr = Math.pow(nx ** 3.2 + ny ** 3.2, 1 / 3.2), ragged = (fbm(X / 120 + 5, Y / 120 + 5) - .5) * .55 + (fbm(X / 26, Y / 26) - .5) * .12;
    const ew = rr + ragged, mInk = st(1.0, .78, rr + ragged * .6 + (fbm(X / 200 + 7, Y / 22) - .5) * .18), mWash = st(.86, .74, ew), near = st(.95, .25, rr), rim = st(.70, .79, ew) * mWash;
    const ink = Math.min(1, Math.max(line, hatch)) * mInk * (.8 + .2 * press);
    // акварель: светлая, с разводами и тёмной каймой
    const m = (ch[0][i] + ch[1][i] + ch[2][i]) / 3 + .001, gain = .74 / Math.max(.2, m * .62 + .3), sat = .62 + .3 * near, pig = (.20 + .26 * (1 - tone[i])) * (.55 + .8 * fbm(X / 110 + 3, Y / 110)) * (.72 + .5 * near) + rim * .13, wa = Math.min(.82, pig) * mWash;
    const a = ink + wa * (1 - ink);
    for (let c = 0; c < 3; c++) { const col = Math.min(255, Math.max(0, (m + (ch[c][i] - m) * sat) * gain * 255)); o[i * 4 + c] = a ? ((INK[c] * ink + col * wa * (1 - ink)) / a) * PAPER[c] : 0 }
    o[i * 4 + 3] = a * 255;
  }
  g.putImageData(out, 0, 0); return cv;
}

/** Письмо, вложенное в страницу: бумага потемнела, снизу тень. Вдвое крупнее, чем на странице. */
async function agePaper(bmp, w, h, pad) {
  const S = 2, layer = () => new OffscreenCanvas((w + pad * 2) * S, (h + pad * 2) * S).getContext("2d");
  const aged = layer(), out = layer();
  aged.imageSmoothingQuality = "high";
  aged.filter = "sepia(.22) saturate(1.35) brightness(1.1) hue-rotate(-5deg)";
  aged.drawImage(bmp, pad * S, pad * S, w * S, h * S);
  bmp.close();
  out.filter = "drop-shadow(2px 4px 2px rgba(50,28,8,.5)) drop-shadow(6px 18px 18px rgba(50,28,8,.38))";
  out.drawImage(aged.canvas, 0, 0);
  return out.canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
}

let queue = Promise.resolve();

self.onmessage = ({ data }) => {
  const { id, spec, frames, size, out, seed, zoom, pin } = data;
  if (pin) {
    agePaper(pin, data.w, data.h, data.pad).catch(() => null).then((blob) => self.postMessage({ id, blob }));
    return;
  }
  // По одному: иначе все сразу загрузили бы большую карту
  queue = queue.then(async () => {
    let blob = null;
    try {
      const cv = await compose(spec, frames, size, zoom);
      if (cv) {
        let done = inkSketch(cv, seed);
        if (out < size) {
          const small = new OffscreenCanvas(out, out), g = small.getContext("2d");
          g.filter = "contrast(1.25) brightness(.96)"; // мелкий рисунок иначе бледный
          g.imageSmoothingQuality = "high";
          g.drawImage(done, 0, 0, out, out);
          done = small;
        }
        blob = await done.convertToBlob({ type: "image/webp", quality: 0.92 });
      }
    } catch (e) {
      console.warn("burn-cinema | дневник находок: рисунок", e);
    }
    for (const f of Object.values(frames ?? {})) f?.close();
    await trim();
    self.postMessage({ id, blob });
  });
};

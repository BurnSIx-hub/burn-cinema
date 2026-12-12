/** Нарратор: фигура персонажа без прозрачных полей. У токенов и вырезок она занимает малую часть холста. */

const cache = new Map();

/**
 * @param {string} src
 * @param {{size?: number, head?: boolean}} [o] head — квадрат вокруг головы, для плиток игроков
 * @returns {Promise<{url: string, box: boolean}|null>} box — у картинки нет прозрачности, она прямоугольная
 */
export function figure(src, { size = 1000, head = false } = {}) {
  if (!src) return Promise.resolve(null);
  const key = `${head}|${src}`;
  if (!cache.has(key)) {
    const p = make(src, size, head);
    cache.set(key, p);
    p.then((r) => { if (!r) cache.delete(key); }); // не загрузилась — в другой раз попробуем снова
  }
  return cache.get(key);
}

async function make(src, size, head) {
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { return null; }
  try {
    const k = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
    const c = new OffscreenCanvas(w, h), ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data, solid = (x, y) => d[(y * w + x) * 4 + 3] > 60;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (solid(x, y)) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0) return { url: src, box: false };
    const box = solid(0, 0) && solid(w - 1, 0);
    let bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (head) {
      const side = Math.max(1, Math.min(bw, Math.round(bh * (box ? 1 : 0.5))));
      let sum = 0, n = 0;
      for (let y = y0; y < y0 + side; y++) for (let x = x0; x <= x1; x++) if (solid(x, y)) { sum += x; n++; }
      x0 = Math.round(Math.max(x0, Math.min((n ? sum / n : x0) - side / 2, x1 + 1 - side)));
      bw = bh = side;
    }
    const o = new OffscreenCanvas(bw, bh);
    o.getContext("2d").drawImage(c, x0, y0, bw, bh, 0, 0, bw, bh);
    return { url: URL.createObjectURL(await o.convertToBlob({ type: "image/webp", quality: 0.92 })), box };
  } catch { return { url: src, box: false }; } // чужой сайт без CORS — показываем как есть
}

const plain = (src) => (src && !src.includes("*") && src !== CONST.DEFAULT_TOKEN ? src : ""); // силуэт-заглушка — не портрет

/** Картинка актёра для реплики: вырезка из кольца, токен без кольца, портрет. */
export function actorArt(actor, token = actor?.prototypeToken) {
  const ring = token?.ring;
  return (ring?.enabled && plain(ring.subject?.texture)) || plain(token?.texture?.src) || plain(actor?.img);
}

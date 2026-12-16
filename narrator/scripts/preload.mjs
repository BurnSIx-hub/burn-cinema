/**
 * Нарратор: картинки и видео, скачанные заранее. Файл целиком ложится в память (blob:),
 * и показ берёт его оттуда — без ожидания сети. Мастер узнаёт, у кого что готово.
 */

const MAX_FILE = 300 * 2 ** 20;  // больше — не держим в памяти, такой файл идёт по сети как раньше
const MAX_ALL = 800 * 2 ** 20;   // всего в памяти; ближайшие важнее дальних
const REPORT_MS = 600;           // как часто говорить Мастеру, сколько скачано

/** src → { state: "loading"|"ready"|"error", got, total, url, used } */
const files = new Map();
/** Последний список Мастера: порядок = важность (ближайшие первыми). */
let order = [];
/** Кому сказать, что файл пропал из памяти. */
let tell = () => {};

/** Готовый файл из памяти, иначе исходный путь. */
export function mediaUrl(src) {
  const f = files.get(src);
  if (f?.state !== "ready") return src;
  f.used = Date.now();
  return f.url;
}

/** Что сейчас с файлом у себя: для ответа Мастеру. pct −1 — размер неизвестен. */
export function fileState(src) {
  const f = files.get(src);
  if (!f) return null;
  return { state: f.state, pct: f.total ? Math.min(100, Math.floor(f.got / f.total * 100)) : -1 };
}

const size = (f) => (f.state === "error" ? 0 : Math.max(f.got, f.total));

/**
 * Освободить место под need байт для src: сначала ненужные (давно не показанные), потом те,
 * что в списке дальше src. Хватило — true.
 */
function room(src, need) {
  const rank = (s) => { const i = order.indexOf(s); return i < 0 ? Infinity : i; };
  const mine = rank(src);
  let all = 0;
  for (const [s, f] of files) if (s !== src) all += size(f);
  const out = [...files.entries()].filter(([s, f]) => s !== src && f.state === "ready" && rank(s) > mine)
    .sort((a, b) => rank(b[0]) - rank(a[0]) || a[1].used - b[1].used);
  for (const [s, f] of out) {
    if (all + need <= MAX_ALL) break;
    URL.revokeObjectURL(f.url);
    files.delete(s);
    all -= f.got;
    tell(s, { state: "wait", pct: 0 });
  }
  return all + need <= MAX_ALL;
}

/**
 * Скачать файлы заранее, по порядку важности. report(src, {state, pct}) — по ходу и в конце.
 * @param {string[]} list
 * @param {(src: string, s: {state: string, pct: number}) => void} report
 */
export function preload(list, report = () => {}) {
  order = [...list];
  tell = report;
  for (const src of list) {
    const have = files.get(src);
    if (have?.state === "ready") { have.used = Date.now(); report(src, fileState(src)); continue; }
    if (have?.state === "loading") continue;
    const f = { state: "loading", got: 0, total: 0, url: "", used: Date.now() };
    files.set(src, f);
    const skip = (state) => { files.delete(src); report(src, { state, pct: 0 }); };
    (async () => {
      let last = 0;
      try {
        const r = await fetch(src);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        f.total = +r.headers.get("content-length") || 0;
        if (f.total > MAX_FILE) { r.body?.cancel(); return skip("big"); }
        if (!room(src, f.total)) { r.body?.cancel(); return skip("full"); }
        const parts = [], reader = r.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          f.got += value.length;
          if (f.got > MAX_FILE) { reader.cancel(); return skip("big"); }
          if (f.got > f.total && !room(src, f.got)) { reader.cancel(); return skip("full"); }
          if (Date.now() - last > REPORT_MS) { last = Date.now(); report(src, fileState(src)); }
        }
        f.url = URL.createObjectURL(new Blob(parts, { type: r.headers.get("content-type") || "" }));
        f.total = f.got;
        f.state = "ready";
      } catch (e) {
        console.warn(`burn-cinema | нарратор: не скачалось заранее ${src}`, e);
        f.state = "error";
      }
      report(src, fileState(src) ?? { state: "error", pct: 0 });
    })();
  }
}

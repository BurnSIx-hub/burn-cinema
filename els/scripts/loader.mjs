/**
 * Присмотр за скачиванием файлов карты.
 *
 * Foundry ждёт каждый файл без предела по времени: оборвётся один — карта не загрузится
 * никогда, а зависший запрос библиотека PIXI отдаёт и всем следующим картам, поэтому
 * помогала только перезагрузка страницы. Здесь файл качаем сами по частям: идут байты —
 * ждём сколько угодно, замолчала вся сеть — обрываем запрос и спрашиваем сервер, жив ли он.
 * Молчит и он — связи нет, ждём её возвращения. Отвечает — дело в файле, качаем заново.
 * Не вышло за TRIES попыток — карта откроется без файла, как и при обычной ошибке 404.
 */
const QUIET = 15; // столько секунд ни по одному файлу ничего не пришло — обрываем
const REPLY = 8000; // столько ждём ответа сервера на проверку связи
const TRIES = 3;
const TICK  = 1000;

export const net = {
  busy: 0,    // сколько файлов качается или ждёт очереди
  quiet: 0,   // секунд подряд ни по одному файлу ничего не пришло
  seen: 0,    // сколько раз что-то пришло: растёт — загрузка жива
};

const jobs = new Set(); // { idle, abort }
const line = [];        // ждут места
const lost = new Set(); // файлы, которые так и не отдались: второй раз на них столько не тратим
let timer = null, free = 0, room = 0;

// Считаем шаги таймера, а не часы: страница, подвисшая на 20 с, не должна решить, что умерла сеть
function tick() {
  if (!net.busy) { clearInterval(timer); timer = null; net.quiet = 0; return; }
  net.quiet++;
  // Пока идут другие файлы, молчащий не трогаем: узкий канал, до него не дошла очередь
  for (const job of jobs) if (++job.idle >= QUIET && net.quiet >= QUIET) job.abort();
}

// Прежде картинки качали рабочие потоки PIXI, по числу ядер. По HTTP/1.1 браузер держит
// шесть соединений, и лишние файлы молчали бы просто в очереди
function slots() {
  const cores = navigator.hardwareConcurrency || 4;
  const proto = performance.getEntriesByType?.("navigation")[0]?.nextHopProtocol ?? "";
  return /^h[23]/.test(proto) ? cores : Math.min(cores, 5);
}

const enter = () => (free > 0 ? void free-- : new Promise((go) => line.push(go)));
const leave = () => { const next = line.shift(); next ? next() : free++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function once(url, options) {
  const ctl = new AbortController();
  const job = { idle: 0, abort: () => ctl.abort() };
  const alive = () => { job.idle = net.quiet = 0; net.seen++; };
  jobs.add(job);
  try {
    const res = await fetch(url, { ...options, signal: ctl.signal });
    alive();
    if (!res.ok || !res.body) return res;
    const parts = [], reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      alive();
    }
    const type = res.headers.get("content-type") ?? "";
    return new Response(new Blob(parts, { type }), { status: res.status, statusText: res.statusText, headers: type ? { "content-type": type } : {} });
  } finally { jobs.delete(job); }
}

// Корень своего сервера спрашивать нельзя: он ведёт на /join, а заход туда завершает сеанс,
// и игрок после перезагрузки оказался бы на странице входа. Берём простой файл и без куки.
const PROBE = "icons/svg/mystery-man.svg";

/** Жив ли сервер: true — ответил сразу, false — связи не было. Своего ждём, пока не вернётся. */
export async function reachable(origin, own) {
  const url = own ? new URL(foundry.utils.getRoute(PROBE), origin).href : origin + "/";
  for (let pause = 1000, first = true; ; pause = Math.min(pause * 2, 10000), first = false) {
    const ctl = new AbortController(), stop = setTimeout(() => ctl.abort(), REPLY);
    try {
      await fetch(url, { method: "HEAD", mode: "no-cors", credentials: "omit", cache: "no-store", signal: ctl.signal });
      return first;
    } catch { if (!own) return true; }
    finally { clearTimeout(stop); }
    await wait(pause);
  }
}

export async function careful(url, options) {
  const at = new URL(url, window.location.href);
  // Встроенные данные сети не касаются; чужой сервер может отказать сразу и навсегда (CORS)
  if (!/^https?:$/.test(at.protocol) || (options?.method ?? "GET") !== "GET") return fetch(url, options);
  const own = at.origin === window.location.origin;
  if (!room) room = free = slots();
  net.busy++;
  timer ??= setInterval(tick, TICK);
  await enter();
  try {
    const tries = lost.has(at.pathname) ? 1 : TRIES;
    for (let spent = 0, again = false; ; again = true) {
      try {
        const res = await once(url, again ? { ...options, cache: "reload" } : options);
        lost.delete(at.pathname);
        return res;
      } catch (err) {
        const hung = err?.name === "AbortError";
        if (!hung && !own) throw err;
        // Не было связи — файл ни при чём, попытку не тратим
        if (await reachable(at.origin, own)) spent++;
        if (spent >= tries) { lost.add(at.pathname); throw hung ? new Error("сервер не отдаёт файл") : err; }
        console.warn(`[ELS] Файл карты ${hung ? "замолчал" : "оборвался"}, качаем заново: ${at.pathname}`);
        await wait(Math.max(1, spent) * 1000);
      }
    }
  } finally {
    net.busy--;
    leave();
  }
}

/** Поставить присмотр. Рабочие потоки PIXI качают мимо нас, поэтому их отключаем: раскодирует браузер и так не в основном потоке. */
export function watchLoading() {
  const adapter = globalThis.PIXI?.settings?.ADAPTER;
  if (!adapter?.fetch || !PIXI.Assets?.setPreferences) return false;
  PIXI.Assets.setPreferences({ preferWorkers: false });
  adapter.fetch = careful;
  return true;
}

/**
 * 🔥 Дневник находок — книга на экране игрока. Заполняется сам: всё, что игрок
 * увидел в плашках осмотра. Разворот 0 и, если нужно, следующие — оглавление,
 * дальше по развороту на находку: слева набросок места, справа текст.
 *
 * Книга — слои рендера (inspect/assets/journal), поверх них обычная вёрстка в
 * координатах 1280 × 860. Хранит и отдаёт дневники ГМ (journal-store.mjs).
 */

import { MODULE_ID } from "./logic.mjs";
import { ROW, byPlace, layoutContents, findWords } from "./finds.mjs";
import { journalOf, journalOwners, journalError } from "./journal-store.mjs";
import { enrich, checkLabel } from "./plaque.mjs";
import { isInk, openPicture } from "./pictures.mjs";

const L = (k) => game.i18n.localize(`BURNINSPECT.Journal.${k}`);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
const ART = new URL("../assets/journal/", import.meta.url).href;

/* ─────────────────────────────── Запрос ─────────────────────────────────── */

let answer = null; // ждёт дневник от ГМа

function askJournal() {
  const gm = game.users.activeGM;
  if (!gm) return Promise.resolve(null);
  return new Promise((done) => {
    const timer = setTimeout(() => answer?.(null), 10000);
    answer = (finds) => { clearTimeout(timer); answer = null; done(finds); };
    game.socket.emit(`module.${MODULE_ID}`, { type: "inspect.journalGet" }, { recipients: [gm.id] });
  });
}

/** Пакеты дневника. senderId называет сервер, поэтому чужой дневник не попросить. */
export function onJournalSocket(msg, senderId) {
  const from = game.users.get(senderId);
  if (msg.type === "inspect.journalGet") {
    if (game.users.activeGM?.id !== game.user.id || !from || from.isGM) return;
    journalOf(senderId).then((finds) => {
      game.socket.emit(`module.${MODULE_ID}`, { type: "inspect.journal", finds }, { recipients: [senderId] });
    }).catch(journalError);
  } else if (msg.type === "inspect.journal" && from?.isGM) answer?.(msg.finds ?? []);
}

/* ─────────────────────────────── Рисунки ────────────────────────────────── */

const sketches = new Map(); // «находка|размер» → адрес рисунка, пусто — карты больше нет; живут, пока открыта страница мира
const letters = new Map();  // адрес письма → адрес его состаренной копии, тоже до перезагрузки
let painters = null;        // два потока-художника при открытой книге: наброски и письма. Письма ждать не должны
const orders = new Map();   // id заказа → что сделать с адресом готовой картинки
let orderId = 0;

/** Заказ художнику; в ответ адрес картинки, пустой — не вышло. null — книгу закрыли, не дождавшись. */
function hire(job, transfer = []) {
  if (!painters) return Promise.resolve(null);
  const id = ++orderId;
  return new Promise((done) => {
    orders.set(id, done);
    painters[job.pin ? 1 : 0].postMessage({ id, ...job }, transfer);
  });
}

const fullUrl = (src) => new URL(foundry.utils.getRoute(src), location.href).href;

/** Кадр видео-карты: в потоке художника видео не открыть. */
async function videoFrame(src) {
  const v = document.createElement("video");
  v.muted = true;
  v.crossOrigin = "anonymous";
  v.preload = "auto";
  v.src = src;
  try {
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = no; setTimeout(no, 8000); });
    return await createImageBitmap(v);
  } catch {
    return null;
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

/** Набросок находки: big — на страницу, иначе маленький в оглавление. */
function sketch(find, big) {
  if (!find.sketch?.layers) return Promise.resolve("");
  const key = `${find.id}|${big ? 1 : 0}`;
  if (!sketches.has(key)) sketches.set(key, paint(find, big, key));
  return sketches.get(key);
}

async function paint(find, big, key) {
  const spec = { ...find.sketch, layers: find.sketch.layers.map((l) => (l.src ? { ...l, src: fullUrl(l.src) } : l)) };
  const frames = {};
  for (const [i, l] of spec.layers.entries()) if (l.src && /\.(webm|mp4|m4v|ogv)(\?|$)/i.test(l.src)) frames[i] = await videoFrame(l.src);
  let seed = 7;
  for (const c of find.id) seed = (seed * 31 + c.charCodeAt(0)) % 9973;
  const token = spec.layers.some((l) => l.fit);
  const url = await hire({ spec, frames, seed, size: big ? 760 : 340, out: big ? 760 : 152, zoom: big ? 1 : token ? 1.15 : 1.5 }, Object.values(frames).filter(Boolean));
  if (url === null) sketches.delete(key); // нарисуем, когда книгу откроют снова
  return url;
}

function hirePainters() {
  painters ??= [0, 1].map(() => {
    const w = new Worker(new URL("./ink-worker.mjs", import.meta.url), { type: "module" });
    w.onmessage = ({ data }) => {
      const done = orders.get(data.id);
      orders.delete(data.id);
      done?.(data.blob ? URL.createObjectURL(data.blob) : "");
    };
    w.onerror = (e) => console.error(`${MODULE_ID} | дневник находок: художник`, e.message);
    return w;
  });
}

function firePainters() {
  for (const w of painters ?? []) w.terminate(); // вместе с ними уходят и раскрытые карты
  painters = null;
  for (const done of orders.values()) done(null);
  orders.clear();
}

/* ─────────────────────────────── Вёрстка ────────────────────────────────── */

const svg = (w, h, body, cls = "") => `<svg class="${cls}" viewBox="0 0 ${w} ${h}" fill="none" stroke="#5b3717" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const FLOURISH = svg(210, 15, '<path d="M2 8C40 3 66 4 92 8" stroke-width="2"/><path d="M208 8C170 3 144 4 118 8" stroke-width="2"/><path d="M105 1.5L110.5 8L105 14.5L99.5 8Z" fill="#7a1d12" stroke="none"/>', "fl");
const END = svg(120, 26, '<path d="M60 13C50 2 36 3 34 11C33 17 41 19 43 13M60 13C70 2 84 3 86 11C87 17 79 19 77 13" stroke-width="2"/><path d="M28 13C18 11 10 12 2 13M92 13C102 11 110 12 118 13" stroke-width="1.7"/><circle cx="60" cy="18" r="2.6" fill="#7a1d12" stroke="none"/>', "end");
const D20 = (ok) => svg(36, 36, `<g stroke="${ok ? "#7a1d12" : "#8a6c44"}" stroke-width="1.9"><path d="M18 2L32 10V26L18 34L4 26V10Z"/><path d="M18 9.5L27 24.5H9ZM18 2V9.5M32 10L27 24.5M4 10L9 24.5M18 34L9 24.5M18 34L27 24.5M4 10L18 9.5L32 10" stroke-width="1.4"/></g>`);
const LENS = svg(22, 22, '<circle cx="9" cy="9" r="6.5" stroke-width="2"/><path d="M14 14L20 20" stroke-width="2.6"/>');
const ARROW = (d) => `<svg viewBox="0 0 40 22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="${d}"/></svg>`;

const pageNo = (n) => `<div class="num">${n}</div>`;
const plain = (html) => {
  const d = document.createElement("template");
  d.innerHTML = html;
  return d.content.textContent.replace(/\s+/g, " ").trim();
};
/** Подпись под рисунком: день, когда находку увидели впервые. */
function dayOf(t) {
  const d = new Date(t);
  const year = d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" };
  return new Intl.DateTimeFormat(game.i18n.lang, { day: "numeric", month: "long", ...year }).format(d);
}

/** Высота первой и прочих страниц оглавления под строки. */
const FIRST = 432, REST = 566;
const frame = () => new Promise(requestAnimationFrame);
const STRIPS = 15, LEAF_W = 535, STRIP_W = LEAF_W / STRIPS, TURN_MS = 760;

const PIN = { w: 332, h: 250, pad: 22 }; // самое большое место под картинку и поле вокруг неё под тень

/**
 * Картинка, вложенная в страницу. Старение бумаги и тень рисуем в саму картинку:
 * стилем они считались бы заново в каждой полосе летящего листа.
 */
async function pinned(pic, alt) {
  const ink = isInk(pic), k = Math.min((ink ? 236 : PIN.w) / pic.naturalWidth, PIN.h / pic.naturalHeight, 1) || 1;
  const w = Math.round(pic.naturalWidth * k), h = Math.round(pic.naturalHeight * k);
  // У SVG без размеров своей ширины может не быть
  let src = pic.src, css = w ? `width:${w}px;height:${h}px` : `max-width:${PIN.w}px;max-height:${PIN.h}px`;
  if (!ink && w) {
    if (!letters.has(pic.src)) letters.set(pic.src, createImageBitmap(pic).then((bitmap) => hire({ pin: bitmap, w, h, pad: PIN.pad }, [bitmap])).catch(() => ""));
    const aged = await letters.get(pic.src);
    if (aged === null) letters.delete(pic.src);
    if (aged) { // иначе вложим как есть: у картинки с чужого сайта браузер точки не отдаёт
      src = aged;
      css = `width:${w + PIN.pad * 2}px;height:${h + PIN.pad * 2}px;margin:-${PIN.pad}px`;
    }
  }
  const zoom = esc(game.i18n.localize("BURNINSPECT.OpenPicture"));
  return `<span class="pin ${ink ? "ink" : "paper"}" data-src="${esc(pic.src)}" role="button" tabindex="0" aria-label="${zoom}"><img src="${esc(src)}" alt="${esc(alt)}" style="${css}"></span>`;
}

/* ──────────────────────────────── Книга ─────────────────────────────────── */

class Journal {
  #root; #book; #L; #R;
  #finds; #owner;         // чей дневник смотрит ГМ; у игрока null
  #owners;
  #ready = new Map();     // находка → {html, pics} для правой страницы
  #q = "";
  #cur = 0;
  #busy = false;
  #still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  #abort = new AbortController();

  constructor(finds, { owner = null, owners = [] } = {}) {
    this.#owner = owner;
    this.#owners = owners;
    this.#take(finds);
    this.#build();
  }

  /** Находки по порядку книги: места, внутри места — как находили. */
  #take(finds) {
    this.#finds = byPlace(finds).flatMap((p) => p.finds);
    this.#contents = layoutContents(byPlace(finds), FIRST, REST);
    this.#shown = this.#contents;
    this.#words = new Map(finds.map((f) => [f, findWords(f, (c) => checkLabel(c))]));
  }
  #contents; #shown; #words;

  /* Развороты: сначала оглавление, потом по находке */
  get #heads() { return Math.ceil(this.#contents.length / 2); }
  get #total() { return this.#heads + this.#finds.length; }
  #findAt(k) { return this.#finds[k - this.#heads] ?? null; }

  #build() {
    const root = this.#root = document.createElement("div");
    root.id = "burn-journal";
    root.innerHTML = `<div class="bj-fit"><div class="bj-book off" role="dialog" aria-label="${esc(L("Name"))}" tabindex="-1">
      <button type="button" class="tab off" inert>${esc(L("Contents"))}</button>
      ${this.#owner ? `<label class="tab who"><select aria-label="${esc(L("Whose"))}">${this.#owners.map((u) => `<option value="${u.id}" ${u.id === this.#owner ? "selected" : ""}>${esc(u.name)}</option>`).join("")}</select></label>` : ""}
      <img class="art" src="${ART}book.webp" alt=""><img class="rib" src="${ART}ribbon.webp" alt="">
      <div class="side L"></div><div class="side R"></div><div class="cast l"></div><div class="cast r"></div>
      <button type="button" class="turn p" aria-label="${esc(L("Back"))}">${ARROW("M38 12C27 8 16 9 4 11M12 3C9 7 7 9 3 11C8 13 10 16 12 20")}</button>
      <button type="button" class="turn n" aria-label="${esc(L("Next"))}">${ARROW("M2 12C13 8 24 9 36 11M28 3C31 7 33 9 37 11C32 13 30 16 28 20")}</button>
      <button type="button" class="x" aria-label="${esc(L("Close"))}"><svg viewBox="0 0 34 34" fill="none" stroke="#3d2408" stroke-width="3.4" stroke-linecap="round"><path d="M10 10L24 24M24 10L10 24"/></svg></button>
    </div></div>`;
    this.#book = root.querySelector(".bj-book");
    this.#L = root.querySelector(".side.L");
    this.#R = root.querySelector(".side.R");
    const { signal } = this.#abort;
    root.addEventListener("click", (e) => this.#click(e));
    root.addEventListener("input", (e) => { if (e.target.matches(".find input")) this.#search(e.target.value); });
    root.addEventListener("change", (e) => { if (e.target.matches(".who select")) this.#switch(e.target.value); });
    root.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches(".pin")) { e.preventDefault(); e.target.click(); }
    });
    window.addEventListener("keydown", (e) => this.#key(e), { capture: true, signal });
    window.addEventListener("resize", () => this.#fit(), { signal });
  }

  async open() {
    hirePainters();
    // Картинки листа раскрываем заранее: они нужны к первому перелистыванию
    const art = ["book", "ribbon", "leaf-r", "leaf-l", "shade-r0", "shade-r1", "shade-l0", "shade-l1"].map((n) => {
      const i = new Image();
      i.src = `${ART}${n}.webp`;
      return i;
    });
    await Promise.all([art[0].decode(), art[1].decode(), document.fonts.load("22px Alegreya"), document.fonts.load("31px Caveat")]).catch(() => {});
    document.body.append(this.#root);
    this.#fit();
    const shown = this.#show();
    void this.#book.offsetWidth; // раскладка сейчас, чтобы книга появилась плавно
    this.#book.classList.remove("off");
    this.#root.classList.add("open");
    this.#book.focus({ preventScroll: true });
    Promise.all([shown, ...art.slice(2).map((i) => i.decode())]).then(() => this.#warm()).catch(() => {});
  }

  /**
   * Провести первый лист невидимо: видеокарта получает его слои сейчас, а не
   * посреди настоящего перелистывания.
   */
  async #warm() {
    const k = this.#step(1);
    if (this.#still || this.#busy || k === null) return;
    await this.#prepare(this.#findAt(k));
    if (this.#busy || Journal.now !== this) return;
    const { leaf, pose } = this.#leaf(this.#right(this.#cur), this.#left(k));
    leaf.classList.add("warm");
    this.#book.append(leaf);
    for (const t of [0.1, 0.4, 0.6, 0.9]) {
      pose(t, 0.02);
      await new Promise((done) => setTimeout(done, 90)); // страницу раскрашивают другие потоки, им нужно время
    }
    leaf.remove();
    this.#uncast();
  }

  #uncast() {
    for (const c of this.#book.querySelectorAll(".cast")) c.style.opacity = 0;
  }

  close() {
    if (Journal.now !== this) return;
    Journal.now = null;
    this.#abort.abort();
    this.#book.classList.add("off");
    this.#root.classList.remove("open");
    firePainters();
    setTimeout(() => this.#root.remove(), 300);
  }

  #fit() {
    this.#root.querySelector(".bj-fit").style.transform = `scale(${Math.min(window.innerWidth / 1290, window.innerHeight / 866)})`;
  }

  /* ───────────── Страницы ───────────── */

  /** Строки одной страницы оглавления. */
  #rows(page) {
    return page.map(({ place, find }) => {
      if (!find) return `<div class="chap">${esc(place || L("NoPlace"))}</div>`;
      const at = this.#heads + this.#finds.indexOf(find), img = this.#drawn.get(`${find.id}|0`);
      return `<button type="button" class="ent" data-go="${at}" data-id="${esc(find.id)}"><span class="pic">${img ? `<img src="${img}" alt="">` : ""}</span>
        <span><strong>${esc(find.title)}</strong><em>${esc(find.parts.map((p) => plain(p.html)).find(Boolean) ?? "")}</em></span><i>${at * 2 + 1}</i></button>`;
    }).join("");
  }
  #drawn = new Map(); // готовые рисунки: «находка|размер» → адрес, пусто — рисовать нечего

  #list(i) {
    const rows = this.#shown[i] ?? [], room = (i ? REST : FIRST) - rows.reduce((h, r) => h + (r.find ? ROW.find : ROW.chap), 0);
    const last = i === this.#shown.length - 1 && rows.length && room >= 48; // концовка, если ей есть место
    const none = i || this.#shown[0].length ? "" : `<p class="none">${esc(L(this.#finds.length ? "NotFound" : "Empty"))}</p>`;
    return `<div class="list">${this.#rows(rows)}${none}${last ? END : ""}</div>`;
  }

  #left(k) {
    if (k >= this.#heads) {
      const f = this.#findAt(k), img = this.#drawn.get(`${f.id}|1`);
      return `<div class="in"><div class="run"><span>${esc(f.scene || L("NoPlace"))}</span></div>
        <div class="plate" data-id="${esc(f.id)}">${img ? `<img src="${img}" alt="">` : img === "" ? END : ""}</div>
        <div class="say">${esc(`${f.title}, ${dayOf(f.t)}`)}</div>${pageNo(k * 2 + 1)}</div>`;
    }
    if (k) return `<div class="in">${this.#list(k * 2)}${pageNo(k * 2 + 1)}</div>`;
    return `<div class="in"><h1 class="ttl">${esc(L("Title"))}</h1>${FLOURISH}
      <label class="find">${LENS}<input type="text" placeholder="${esc(L("Find"))}" aria-label="${esc(L("Find"))}" value="${esc(this.#q)}"></label>${this.#list(0)}${pageNo(1)}</div>`;
  }

  #right(k) {
    if (k < this.#heads) return `<div class="in">${this.#list(k * 2 + 1)}${pageNo(k * 2 + 2)}</div>`;
    const f = this.#findAt(k);
    return `<div class="in"><h1 class="${f.title.length > 45 ? "long" : ""}">${esc(f.title)}</h1>${FLOURISH}<div class="flow">${this.#ready.get(f.id) ?? ""}</div>${pageNo(k * 2 + 2)}</div>`;
  }

  /** Правая страница находки: тексты с живыми ссылками, картинки приколоты отдельно. */
  async #prepare(f) {
    const ready = this.#ready; // ГМ мог взять другой дневник, а номера находок в них общие
    if (!f || ready.has(f.id)) return;
    const parts = [];
    for (const [i, p] of f.parts.entries()) {
      const box = document.createElement("div");
      box.innerHTML = await enrich(p.html);
      const pins = [];
      for (const img of box.querySelectorAll("img")) {
        if (img.closest("a")) continue;
        const pic = new Image();
        pic.src = img.getAttribute("src");
        await pic.decode().catch(() => {});
        pins.push(await pinned(pic, img.alt));
        const wrap = img.parentElement;
        img.remove();
        if (wrap !== box && !wrap.textContent.trim() && !wrap.children.length) wrap.remove();
      }
      const text = box.innerHTML.trim();
      if (p.check) {
        const how = game.i18n.localize(`BURNINSPECT.${p.check.ok ? "Success" : "Failure"}`);
        parts.push(`<div class="chk ${p.check.ok ? "" : "no"}">${D20(p.check.ok)}<b>${esc(checkLabel(p.check))}, ${esc(how)}</b>${text}</div>`);
      } else if (text) parts.push(`<div class="txt ${!i && box.textContent.trim().length > 33 ? "cap" : ""}">${text}</div>`); // буквица — от двух строк
      parts.push(...pins);
    }
    ready.set(f.id, parts.join("") + (parts.at(-1)?.startsWith("<span class=\"pin") ? "" : END));
  }

  /** Заказать рисунки разворота; готовый встаёт на место сам. Обещание — когда готовы все. */
  #draw(k) {
    const f = this.#findAt(k);
    const want = f ? [[f, 1]] : [this.#shown[k * 2], this.#shown[k * 2 + 1]].flatMap((p) => (p ?? []).filter((r) => r.find).map((r) => [r.find, 0]));
    return Promise.all(want.map(([find, big]) => {
      const key = `${find.id}|${big}`;
      return this.#drawn.has(key) ? null : sketch(find, !!big).then((url) => {
        if (url === null || this.#drawn.has(key)) return;
        this.#drawn.set(key, url);
        for (const el of this.#root.querySelectorAll(big ? ".plate" : ".ent")) {
          if (el.dataset.id !== find.id) continue;
          const box = big ? el : el.querySelector(".pic");
          if (!box.firstChild) box.innerHTML = url ? `<img class="fresh" src="${url}" alt="">` : big ? END : "";
        }
      });
    }));
  }

  async #show() {
    const k = this.#cur;
    await this.#prepare(this.#findAt(k));
    if (k !== this.#cur) return;
    this.#L.innerHTML = this.#left(k);
    this.#R.innerHTML = this.#right(k);
    this.#bar();
    this.#book.querySelector(".rib").classList.toggle("off", k > 0);
    return this.#around();
  }

  /** Соседние развороты готовим заранее, чтобы лист пошёл сразу. */
  #around() {
    const jobs = [this.#draw(this.#cur)];
    for (const k of [this.#step(1), this.#step(-1)]) if (k !== null) jobs.push(this.#prepare(this.#findAt(k)), this.#draw(k));
    return Promise.all(jobs);
  }

  /** Куда ведёт уголок; null — дальше некуда. Пустые страницы найденного пропускаем. */
  #step(by) {
    const full = Math.ceil(this.#shown.length / 2);
    let k = this.#cur + by;
    if (k >= full && k < this.#heads) k = by > 0 ? this.#heads : full - 1;
    return k < 0 || k >= this.#total ? null : k;
  }

  #bar() {
    this.#book.querySelector(".turn.p").disabled = this.#step(-1) === null;
    this.#book.querySelector(".turn.n").disabled = this.#step(1) === null;
    const tab = this.#book.querySelector(".tab");
    tab.classList.toggle("off", !this.#cur);
    tab.inert = !this.#cur;
  }

  #search(text) {
    this.#q = text;
    const q = text.trim().toLowerCase();
    const hits = q ? this.#finds.filter((f) => this.#words.get(f).includes(q)) : this.#finds;
    this.#shown = q ? layoutContents(byPlace(hits), FIRST, REST) : this.#contents;
    if (this.#cur) return; // лист уже летит, оглавление ляжет новым
    // Поле поиска не перерисовываем: в нём печатают
    this.#L.querySelector(".list").outerHTML = this.#list(0);
    this.#R.innerHTML = this.#right(0);
    this.#bar();
    this.#draw(0);
  }

  /* ───────────── Перелистывание ───────────── */

  /**
   * Лист из узких полос, каждая чуть повёрнута к прошлой: страница гнётся, а не
   * хлопает, как дверца. Тени полос — готовые картинки, меняется лишь прозрачность.
   * @returns {{leaf: HTMLElement, pose: Function}} pose(t) ставит лист: 0 — лежит справа, 1 — слева
   */
  #leaf(front, back) {
    const leaf = document.createElement("div");
    leaf.className = "leaf";
    leaf.inert = true;
    const strips = [];
    let host = leaf;
    for (let i = 0; i < STRIPS; i++) {
      const s = document.createElement("div"), a = -i * STRIP_W, b = -(STRIPS - 1 - i) * STRIP_W;
      s.className = "s";
      s.style.cssText = `left:${i ? STRIP_W : 0}px;width:${STRIP_W}px`;
      s.innerHTML = `<div class="f a"><div class="pr" style="left:${a}px"><div class="side R">${front}</div></div><div class="sh r1" style="background-position:${a}px 0"></div><div class="sh r0" style="background-position:${a}px 0"></div></div>
        <div class="f b"><div class="pl" style="left:${b}px"><div class="side L">${back}</div></div><div class="sh l0" style="background-position:${b}px 0"></div><div class="sh l1" style="background-position:${b}px 0"></div></div>`;
      host.append(s);
      host = s;
      strips.push(s);
    }
    const shF = leaf.querySelectorAll(".f.a > .sh"), shB = leaf.querySelectorAll(".f.b > .sh");
    const right = this.#book.querySelector(".cast.r"), left = this.#book.querySelector(".cast.l"), lit = [];
    const pose = (t, cast = 1) => {
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const bend = Math.sin(Math.PI * e) * 62 * (1 - 0.35 * e);
      let sum = 0;
      for (let i = 0; i < STRIPS; i++) {
        const u = i / (STRIPS - 1), r = i ? (-bend / STRIPS) * (1.7 - 1.4 * u) : -e * 180 + bend * 0.55;
        sum += r;
        strips[i].style.transform = `rotateY(${Math.max(-180, Math.min(i ? 99 : 0, r))}deg)`;
        lit[i] = Math.sin((Math.min(180, Math.max(0, -sum)) * Math.PI) / 180);
      }
      for (let i = 0; i < STRIPS; i++) {
        const a = (lit[i] + (lit[i - 1] ?? lit[i])) / 2, b = (lit[i] + (lit[i + 1] ?? lit[i])) / 2;
        shF[i * 2].style.opacity = a * 0.34;
        shF[i * 2 + 1].style.opacity = b * 0.34;
        shB[i * 2].style.opacity = a * 0.3;
        shB[i * 2 + 1].style.opacity = b * 0.3;
      }
      // Тень листа на страницах под ним
      right.style.opacity = Math.max(0, Math.cos(e * Math.PI)) * Math.sin(Math.PI * Math.min(1, e * 1.6)) * 0.5 * cast;
      left.style.opacity = Math.max(0, -Math.cos(e * Math.PI)) * Math.sin(Math.PI * e) * cast;
    };
    return { leaf, pose };
  }

  /** Перелистнуть к развороту k. */
  async go(k) {
    if (this.#busy || k === null || k === this.#cur || k < 0 || k >= this.#total) return;
    this.#busy = true;
    try {
      await this.#prepare(this.#findAt(k));
      const fwd = k > this.#cur, old = this.#cur;
      if (this.#still) {
        this.#cur = k;
        return await this.#show();
      }
      const { leaf, pose } = this.#leaf(this.#right(fwd ? old : k), this.#left(fwd ? k : old));
      const scroll = fwd ? this.#R.querySelector(".flow")?.scrollTop : 0;
      pose(fwd ? 0 : 1);
      this.#book.append(leaf);
      if (scroll) for (const el of leaf.querySelectorAll(".side.R .flow")) el.scrollTop = scroll;
      await Promise.all([...leaf.querySelectorAll("img")].slice(0, 8).map((i) => i.decode().catch(() => {})));
      await frame(); // лист уже на месте, но ещё лежит: браузер его раскрашивает
      await frame();
      this.#cur = k;
      this.#bar();
      if (k) this.#book.querySelector(".rib").classList.add("off");
      // Под листом уже новая страница
      if (fwd) this.#R.innerHTML = this.#right(k); else this.#L.innerHTML = this.#left(k);
      await frame();
      await new Promise((done) => {
        let t0 = null;
        const step = (now) => {
          t0 ??= now;
          const t = Math.min(1, (now - t0) / TURN_MS);
          pose(fwd ? t : 1 - t);
          if (t < 1 && this.#root.isConnected) requestAnimationFrame(step); else done();
        };
        requestAnimationFrame(step);
      });
      if (fwd) this.#L.innerHTML = this.#left(k); else this.#R.innerHTML = this.#right(k);
      this.#uncast();
      leaf.remove();
      this.#book.querySelector(".rib").classList.toggle("off", k > 0);
      this.#around();
    } finally {
      this.#busy = false;
    }
  }

  /* ───────────── Мышь и клавиши ───────────── */

  #click(e) {
    if (e.target === this.#root) return this.close();
    const el = e.target.closest("button, .pin");
    if (!el) return;
    if (el.dataset.go) this.go(Number(el.dataset.go));
    else if (el.matches(".pin")) openPicture({ src: el.dataset.src, alt: el.querySelector("img").alt });
    else if (el.matches(".turn")) this.go(this.#step(el.matches(".n") ? 1 : -1));
    else if (el.matches(".tab")) this.go(0);
    else if (el.matches(".x")) this.close();
  }

  #key(e) {
    if (document.querySelector(".burn-inspect-zoom.open")) return; // картинка поверх книги закроется сама
    // Поверх книги открыто окно или печатают в поле — клавиши не наши
    const own = this.#root.contains(document.activeElement) || document.activeElement === document.body;
    const typing = document.activeElement?.matches("input, select");
    if (e.key === "Escape" && own) this.close();
    else if (own && !typing && (e.key === "ArrowRight" || e.key === "ArrowLeft")) this.go(this.#step(e.key === "ArrowRight" ? 1 : -1));
    else return;
    e.preventDefault();
    e.stopImmediatePropagation(); // стрелки двигали бы токен, Esc открыл бы меню
  }

  /** ГМ берёт дневник другого игрока. */
  async #switch(userId) {
    this.#owner = userId;
    const finds = await journalOf(userId).catch(journalError);
    while (this.#busy) await frame(); // лист ещё летит
    if (!finds || Journal.now !== this || this.#owner !== userId) return;
    this.#q = "";
    this.#cur = 0;
    this.#ready = new Map();
    this.#drawn.clear();
    this.#take(finds);
    this.#show();
  }

  static now = null;
}

/** Открыть дневник: игроку — свой, ГМу — любого игрока. */
export async function openJournal() {
  if (Journal.now) return;
  let finds, who = {};
  if (game.user.isGM) {
    try {
      const owners = await journalOwners();
      if (!owners.length) return void ui.notifications.info(L("NoJournals"));
      who = { owners, owner: owners[0].id };
      finds = await journalOf(owners[0].id);
    } catch (e) {
      return journalError(e);
    }
  } else {
    if (answer) return; // уже спросили
    finds = await askJournal();
    if (!finds) return void ui.notifications.warn(L("NoGM"));
  }
  if (Journal.now) return;
  Journal.now = new Journal(finds, who);
  await Journal.now.open();
}


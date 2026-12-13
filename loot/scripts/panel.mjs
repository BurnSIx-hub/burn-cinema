/** 🔥 Добыча — окно игрока у тела: кожа, камень или тень. Рисует то, что прислал ГМ. */

import { MODULE_ID } from "./logic.mjs";
import { makeDraggable, moveTo, savedPos } from "./drag.mjs";

const L = (k) => game.i18n.localize(`BURNLOOT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNLOOT.${k}`, d);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

/** Живописный кошель из Fifthpendium, если он есть; иначе иконка ядра. */
export const coinImg = () => (game.modules.get("ag-fifthpendium")?.active
  ? "modules/ag-fifthpendium/assets/dmg/full/items/coin-purse.webp"
  : "icons/commodities/currency/coins-plain-stack-gold.webp");

/** Виды окна. Каждый игрок выбирает свой (chooser.mjs). */
export const LOOKS = ["hide", "stone", "shade"];
export const currentLook = () => {
  const v = game.settings.get(MODULE_ID, "lootLook");
  return LOOKS.includes(v) ? v : LOOKS[0];
};

let cur = null; // {el, view, onClose}

export const panelToken = () => cur?.view.body ?? null;

export function closePanel() {
  const c = cur;
  if (!c) return;
  cur = null;
  window.removeEventListener("keydown", c.key, true);
  c.onClose?.();
  c.el.classList.add("closing");
  setTimeout(() => c.el.remove(), 180);
}

/** Иконки ядра нарисованы на чёрном квадрате — их края растворяются в коже. */
const square = (src) => /^\/?(icons\/|systems\/dnd5e\/icons\/)/.test(src) && !/\.svg$/i.test(src);

export function cell({ id, img, name, sub, cls = "", qty = 1, faces = [] }) {
  const svg = /\.svg$/i.test(img) ? "svg" : square(img) ? "sq" : "";
  return `<button type="button" class="blp-item ${cls}" data-item="${esc(id)}" data-tooltip="${esc(L(faces.length ? "WantTip" : "TakeTip"))}">
    <span class="blp-pic ${svg}"><img src="${esc(img)}" alt=""></span>${faces.length ? `<span class="blp-faces">${faces.map((f) => `<img src="${esc(f)}" alt="">`).join("")}</span>` : ""}
    <span class="blp-name">${esc(name)}</span><span class="blp-sub">${esc([qty > 1 ? `× ${qty}` : "", faces.length ? LF("Wanting", { n: faces.length }) : sub].filter(Boolean).join(", "))}</span>
  </button>`;
}

/** Строка списка — для камня и тени. */
function row({ id, img, name, sub, kind = "", cls = "", qty = 1, faces = [] }) {
  const svg = /\.svg$/i.test(img) ? "svg" : square(img) ? "sq" : "";
  return `<button type="button" class="blp-row ${cls}" data-item="${esc(id)}" data-tooltip="${esc(L(faces.length ? "WantTip" : "TakeTip"))}">
    <span class="blp-pic ${svg}"><img src="${esc(img)}" alt=""></span>
    <span class="blp-text"><span class="blp-name">${esc(name)}</span><span class="blp-sub">${esc([kind, sub].filter(Boolean).join(", "))}</span></span>
    ${faces.length ? `<span class="blp-faces">${faces.map((f) => `<img src="${esc(f)}" alt="">`).join("")}</span>` : ""}
    <span class="blp-qty">${qty > 1 ? `× ${qty}` : ""}</span>
  </button>`;
}

const CORNER = '<svg class="blp-corner" viewBox="0 0 54 54" fill="none" stroke="#a8875a" stroke-width="1.2" aria-hidden="true"><path d="M1 54V14C1 6 6 1 14 1H54"/><path d="M7 54V22C7 13 13 7 22 7H54" opacity=".5"/><circle cx="14" cy="14" r="2.2" fill="#a8875a"/></svg>';

/** Внутренность окна. face — картинка тела (камень и тень показывают её в шапке), see — тело можно осмотреть. */
export function body(v, look = "hide", face = "", see = false) {
  const list = look !== "hide";
  const draw = list ? row : cell;
  const cells = [];
  if (v.coins) cells.push(draw({
    id: "coins", img: coinImg(), cls: "coins",
    name: `${v.coins} ${game.i18n.localize(CONFIG.DND5E?.currencies?.[v.den]?.abbreviation ?? v.den)}`,
    sub: v.split ? L("Split") : ""
  }));
  for (const it of v.items) cells.push(draw({ ...it, cls: it.clue ? "clue" : `r-${it.rarity || "common"}` }));
  const skill = v.check ? game.i18n.localize(CONFIG.DND5E?.skills?.[v.check.skill]?.label ?? v.check.skill) : "";
  const roll = v.check && !v.check.tried
    ? `<button type="button" class="blp-btn ${cells.length ? "" : "go"}" data-act="roll">${esc(LF(v.harvest ? "HarvestBtn" : "SearchBtn", { skill }))}</button>` : "";
  const all = cells.length ? `<button type="button" class="blp-btn go" data-act="all">${esc(L("TakeAll"))}</button>` : "";
  const seek = see ? `<button type="button" class="blp-btn" data-act="look"><i class="fa-solid fa-magnifying-glass" inert></i> ${esc(L("Inspect"))}</button>` : "";
  const foot = all || roll || seek ? `<div class="blp-foot">${all}${roll}${seek}</div>` : "";
  if (list) return `${look === "stone" ? CORNER.repeat(4) : ""}<button type="button" class="blp-close" aria-label="${esc(L("Close"))}">×</button>
    <div class="blp-head">${face ? `<span class="blp-face"><img src="${esc(face)}" alt=""></span>` : ""}
      <div><div class="blp-title" data-tooltip="${esc(L("DragTip"))}">${esc(v.name)}</div>
      <div class="blp-count">${cells.length ? esc(LF("Finds", { n: cells.length })) : ""}</div></div></div>
    <div class="blp-note" role="status"></div>
    ${cells.length ? `<div class="blp-grid blp-list">${cells.join("")}</div>`
      : `<div class="blp-empty">${esc(L(v.harvest && roll ? "HarvestReady" : "NothingSeen"))}</div>`}
    ${foot}`;
  return `<button type="button" class="blp-close" aria-label="${esc(L("Close"))}">×</button>
    <div class="blp-title" data-tooltip="${esc(L("DragTip"))}">${esc(v.name)}</div>
    <div class="blp-note" role="status"></div>
    ${cells.length ? `<div class="blp-grid n${Math.min(3, cells.length)}">${cells.join("")}</div>`
      : `<div class="blp-empty">${esc(L(v.harvest && roll ? "HarvestReady" : "NothingSeen"))}</div>`}
    ${foot}`;
}

/** Зона «Осмотра предметов» на этом теле, если игроку есть что смотреть. */
const zoneOf = (view) => {
  const td = canvas.tokens?.get(view.bodyId)?.document;
  return td ? game.burnCinema.inspect?.zoneOf(td) ?? null : null;
};

/** Лицо тела: видео в <img> не показать, тогда картинка актёра. */
export function faceOf(td) {
  const src = [td?.texture?.src, td?.actor?.img].find((s) => s && !/\.(webm|mp4|m4v|ogv)(\?|$)/i.test(s));
  return src ?? "";
}

function place(el, token) {
  // Игрок уже ставил окно сам — открываем там же.
  const mine = savedPos("panel");
  if (mine) return moveTo(el, mine.x, mine.y);
  const r = { w: el.offsetWidth, h: el.offsetHeight };
  const W = window.innerWidth, H = window.innerHeight, m = 10;
  let left = (W - r.w) / 2, top = (H - r.h) / 2;
  if (token) {
    const b = token.bounds;
    const p = canvas.clientCoordinatesFromCanvas({ x: b.x, y: b.y });
    const q = canvas.clientCoordinatesFromCanvas({ x: b.x + b.width, y: b.y + b.height });
    const right = document.getElementById("sidebar")?.getBoundingClientRect().left || W;
    const lim = Math.min(W, right > W / 2 ? right : W);
    left = q.x + 24;
    if (left + r.w > lim - m) left = p.x - 24 - r.w;
    if (left < m) left = Math.max(m, Math.min(lim - r.w - m, q.x + 24));
    top = (p.y + q.y) / 2 - r.h / 2;
  }
  el.style.left = `${Math.round(Math.max(m, Math.min(W - r.w - m, left)))}px`;
  el.style.top = `${Math.round(Math.max(m, Math.min(H - r.h - m, top)))}px`;
}

export function openPanel(view, actions, token, onClose) {
  const same = cur?.view.body === view.body;
  if (cur && !same) closePanel();
  if (!cur) {
    const el = document.createElement("div");
    el.className = "burn-loot-panel";
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.addEventListener("click", (ev) => {
      if (ev.target.closest(".blp-close")) return closePanel();
      const item = ev.target.closest("[data-item]"), act = ev.target.closest("[data-act]");
      const btn = item ?? act;
      if (!btn || btn.disabled || !cur) return;
      if (item) { btn.disabled = true; actions.take(cur.view, item.dataset.item); }
      else if (act.dataset.act === "all") { btn.disabled = true; actions.take(cur.view, "all"); }
      else if (act.dataset.act === "look") {
        const zone = zoneOf(cur.view);
        if (zone) game.burnCinema.inspect.inspectZone(zone, { event: ev }).catch((e) => console.error("burn-cinema | добыча", e));
      } else {
        btn.disabled = true; // снова включится, если игрок закрыл окно броска
        Promise.resolve(actions.roll(cur.view, ev)).catch((e) => console.error("burn-cinema | добыча", e))
          .finally(() => { btn.disabled = false; });
      }
      // ГМ мог отключиться, ответа не будет — не держать кнопку вечно.
      if (btn.disabled && btn.dataset.act !== "roll") setTimeout(() => { btn.disabled = false; }, 4000);
    });
    const key = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closePanel();
    };
    window.addEventListener("keydown", key, true);
    makeDraggable(el, "panel", () => place(el, canvas.tokens?.get(cur?.view.bodyId)));
    document.body.appendChild(el);
    cur = { el, key };
  }
  cur.view = view;
  cur.actions = actions;
  cur.onClose = onClose;
  const look = currentLook();
  cur.el.classList.remove(...LOOKS.map((k) => `look-${k}`));
  cur.el.classList.add(`look-${look}`);
  const top = same ? cur.el.querySelector(".blp-grid")?.scrollTop : 0;
  cur.el.innerHTML = body(view, look, faceOf((token ?? canvas.tokens?.get(view.bodyId))?.document), !!zoneOf(view));
  if (top) { const g = cur.el.querySelector(".blp-grid"); if (g) g.scrollTop = top; }
  if (same) moveTo(cur.el, cur.el.offsetLeft, cur.el.offsetTop);
  else {
    place(cur.el, token);
    void cur.el.offsetWidth;
    cur.el.classList.add("open");
  }
  // Всё забрано и искать больше нечего — окно закрывается само.
  if (same && !view.coins && !view.items.length && (!view.check || view.check.tried)) setTimeout(() => {
    if (cur?.view === view) closePanel();
  }, 3000);
}

/** Игрок сменил вид при открытом окне. */
export function redrawPanel() {
  if (cur) openPanel(cur.view, cur.actions, null, cur.onClose);
}

export function panelNotice(text) {
  const n = cur?.el.querySelector(".blp-note");
  if (n) n.textContent = text;
}

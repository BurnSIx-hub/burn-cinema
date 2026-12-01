/** 🔥 Добыча — перетаскивание своих окон и память места (у каждого игрока своя). */

import { MODULE_ID } from "./logic.mjs";

const KEY = "lootPanelPos";
const M = 6;

export function registerDrag() {
  game.settings.register(MODULE_ID, KEY, { scope: "client", config: false, type: Object, default: {} });
}

export const savedPos = (name) => {
  const p = game.settings.get(MODULE_ID, KEY)?.[name];
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) ? p : null;
};

function save(name, pos) {
  const all = { ...(game.settings.get(MODULE_ID, KEY) ?? {}) };
  if (pos) all[name] = pos; else delete all[name];
  game.settings.set(MODULE_ID, KEY, all);
}

/** Поставить окно в точку, не выпуская за экран. */
export function moveTo(el, x, y) {
  const px = Math.max(M, Math.min(window.innerWidth - el.offsetWidth - M, x));
  const py = Math.max(M, Math.min(window.innerHeight - el.offsetHeight - M, y));
  el.style.left = `${Math.round(px)}px`;
  el.style.top = `${Math.round(py)}px`;
}

/**
 * Тянуть окно за любое место, кроме кнопок. Двойной щелчок забывает место.
 * @param {HTMLElement} el
 * @param {string} name   — под каким именем помнить место
 * @param {() => void} onReset
 */
export function makeDraggable(el, name, onReset) {
  let d = null;
  el.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.target.closest("button, input, select, a")) return;
    // Полоса прокрутки — не место для захвата.
    const g = ev.target.closest(".blp-grid");
    if (g && ev.clientX > g.getBoundingClientRect().left + g.clientWidth) return;
    d = { id: ev.pointerId, x: ev.clientX - el.offsetLeft, y: ev.clientY - el.offsetTop, sx: ev.clientX, sy: ev.clientY, on: false };
    // Сразу, а не с первым сдвигом: при рывке мышь успевает выйти из окна.
    try { el.setPointerCapture(d.id); } catch { /* указатель уже отпущен */ }
  });
  el.addEventListener("pointermove", (ev) => {
    if (!d || ev.pointerId !== d.id) return;
    if (!d.on) {
      if (Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 4) return;
      d.on = true;
      el.classList.add("dragging");
    }
    moveTo(el, ev.clientX - d.x, ev.clientY - d.y);
  });
  const end = (ev) => {
    if (!d || ev.pointerId !== d.id) return;
    if (d.on) {
      el.classList.remove("dragging");
      save(name, { x: el.offsetLeft, y: el.offsetTop });
    }
    d = null;
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("dblclick", (ev) => {
    if (ev.target.closest("button, input, select, a")) return;
    save(name, null);
    onReset();
  });
}

/** Окно ГМа (ApplicationV2): тянуть за любое пустое место, а не только за шапку. */
export function dragByBody(app, el) {
  let d = null;
  el.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.target.closest("button, input, select, a, label, summary, details, img, .blm-item, .blm-body")) return;
    const s = ev.target.closest(".blm-list, .blm-items, .blm-side, .blm-left, .blm-right, .blm-cols, .window-content");
    if (s && ev.clientX > s.getBoundingClientRect().left + s.clientWidth) return; // полоса прокрутки
    d = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, left: app.position.left, top: app.position.top };
    try { el.setPointerCapture(d.id); } catch { /* указатель уже отпущен */ }
  });
  el.addEventListener("pointermove", (ev) => {
    if (d?.id === ev.pointerId) app.setPosition({ left: d.left + ev.clientX - d.x, top: d.top + ev.clientY - d.y });
  });
  const end = (ev) => { if (d?.id === ev.pointerId) d = null; };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

/** 🔥 Осмотр — выбор предмета щелчком по карте: тайл, место, стена, дверь, токен. */

import { distToSegment } from "./logic.mjs";

const L = (k) => game.i18n.localize(`BURNINSPECT.${k}`);

let pick = null;

export function stopPick() {
  if (!pick) return;
  const p = pick;
  pick = null;
  window.removeEventListener("pointerdown", p.down, true);
  window.removeEventListener("pointermove", p.move, true);
  window.removeEventListener("keydown", p.key, true);
  canvas.app?.view?.classList.remove("burn-inspect-picking");
  if (!p.gfx.destroyed) p.gfx.destroy();
  ui.notifications.remove(p.note);
  p.onEnd?.();
}

/** Предметы этажа, который сейчас смотрит ГМ. */
const here = (layer) => layer.placeables.filter((o) => o.document.viewed !== false);

function tileAt(p) {
  const hits = here(canvas.tiles).filter((t) => t.visible !== false && t.bounds?.contains(p.x, p.y));
  hits.sort((a, b) => (b.document.elevation - a.document.elevation) || (b.document.sort - a.document.sort));
  return hits[0] ?? null;
}

function tokenAt(p) {
  const hits = here(canvas.tokens).filter((t) => t.bounds.contains(p.x, p.y));
  hits.sort((a, b) => a.w * a.h - b.w * b.h);
  return hits[0] ?? null;
}

const wallsFor = (kind) => here(canvas.walls).filter((w) => kind === "wall" || w.document.door !== CONST.WALL_DOOR_TYPES.NONE);

/** Ближайшая стена не дальше 30 точек экрана. */
function wallAt(p, kind) {
  let best = null, d = 30 / canvas.stage.scale.x;
  for (const w of wallsFor(kind)) {
    const c = distToSegment(p.x, p.y, ...w.document.c);
    if (c < d) { d = c; best = w; }
  }
  return best;
}

const FIND = { tile: tileAt, token: tokenAt, wall: (p) => wallAt(p, "wall"), door: (p) => wallAt(p, "door") };

/**
 * Ждёт щелчка. Правой кнопкой карту можно двигать, Esc отменяет.
 * @param {"tile"|"point"|"wall"|"door"|"token"} kind
 * @param {{onPick: Function, onEnd?: Function}} cb — onPick получает документ,
 *   а для «места» — точку сцены
 */
export function startPick(kind, { onPick, onEnd }) {
  stopPick();
  const view = canvas.app?.view;
  if (!view) return onEnd?.();
  const lines = kind === "wall" || kind === "door";
  const gfx = new PIXI.Graphics();
  gfx.eventMode = "none";
  gfx.zIndex = 1001;
  (canvas.interface ?? canvas.stage).addChild(gfx);

  const draw = (hit) => {
    const w = 3 / canvas.stage.scale.x;
    gfx.clear();
    // На слое токенов стен не видно: показываем те, что можно выбрать
    if (lines) {
      gfx.lineStyle({ width: w, color: 0xf3c76b, alpha: 0.75 });
      for (const x of wallsFor(kind)) {
        const c = x.document.c;
        gfx.moveTo(c[0], c[1]).lineTo(c[2], c[3]);
      }
    }
    if (!hit) return;
    gfx.lineStyle({ width: w * (lines ? 3 : 1), color: 0xfff0c8, alpha: 1 });
    if (lines) {
      const c = hit.document.c;
      gfx.moveTo(c[0], c[1]).lineTo(c[2], c[3]);
    } else gfx.drawRect(hit.bounds.x, hit.bounds.y, hit.bounds.width, hit.bounds.height);
  };
  const at = (ev) => canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });
  const move = (ev) => { if (ev.target === view) draw(FIND[kind]?.(at(ev)) ?? null); };
  const down = (ev) => {
    if (ev.target !== view || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const p = at(ev);
    const hit = FIND[kind] ? FIND[kind](p)?.document : p;
    if (!hit) return void ui.notifications.warn(L(`PickNone.${kind}`));
    stopPick();
    onPick(hit);
  };
  const key = (ev) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    stopPick();
  };
  game.tooltip.deactivate(); // кнопка, на которую нажали, сейчас спрячется вместе с окном
  pick = { move, down, key, gfx, onEnd, note: ui.notifications.info(L(`Pick.${kind}`), { permanent: true }) };
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("keydown", key, true);
  view.classList.add("burn-inspect-picking");
  draw(null);
}

/**
 * 🔥 Осмотр — к чему привязана зона: стена, дверь или токен.
 *
 * Зона и здесь остаётся регионом: форма, дистанция, подсветка и плашка общие.
 * За токеном регион двигает и вместе с ним удаляет само ядро (attachment.token),
 * вдоль стены его ставит этот файл. Что с предметом сейчас (дверь заперта,
 * токен мёртв), каждый клиент читает у самого предмета, в зоне это не хранится.
 */

import { BEHAVIOR_TYPE, TARGET, MAIN, normalizeSystem, stateFor, stripAround } from "./logic.mjs";

const targetOf = (behavior) => normalizeSystem(behavior.system).target;

/** Стены зоны, которые ещё есть на сцене. */
export function wallsOf(behavior) {
  const walls = behavior.parent?.parent?.walls;
  return targetOf(behavior).walls.map((id) => walls?.get(id)).filter(Boolean);
}

export const isSecretDoor = (w) => w.door === CONST.WALL_DOOR_TYPES.SECRET;

/** Токен зоны; null — зона не про токен или токена уже нет. */
export function tokenOf(behavior) {
  return targetOf(behavior).kind === TARGET.TOKEN ? behavior.parent?.attachment?.token ?? null : null;
}

/** Мёртв ли токен — по тем же правилам, что у «Добычи». */
export const isDead = (td) => !!game.burnCinema?.loot?.isDead?.(td);

/** Состояние предмета на деле: main, locked, open, found, alive. */
export function nowOf(behavior) {
  const { kind } = targetOf(behavior);
  if (kind === TARGET.TOKEN) return isDead(tokenOf(behavior)) ? MAIN : "alive";
  if (kind !== TARGET.WALL && kind !== TARGET.DOOR) return MAIN;
  const doors = wallsOf(behavior).filter((w) => w.door !== CONST.WALL_DOOR_TYPES.NONE);
  if (!doors.length || doors.some(isSecretDoor)) return MAIN;
  if (kind === TARGET.WALL) return "found";
  const { LOCKED, OPEN } = CONST.WALL_DOOR_STATES;
  return doors[0].ds === OPEN ? "open" : doors[0].ds === LOCKED ? "locked" : MAIN;
}

/** Действующий текст зоны сейчас или null: осматривать нечего. */
export const currentState = (behavior) => stateFor(behavior.system, nowOf(behavior));

/** Есть ли у пользователя токен зоны перед глазами. Зонам без токена — всегда да. */
export function targetVisible(behavior) {
  if (targetOf(behavior).kind !== TARGET.TOKEN || game.user.isGM) return true;
  const td = tokenOf(behavior);
  return !!td && !td.hidden && !td.isSecret && !!td.object?.visible;
}

/* ─────────────────────────────── Форма ──────────────────────────────────── */

/** Полоса вдоль стен: в ней и значок двери, и косяки. */
export function wallShapes(walls, scene) {
  const half = scene.grid.size * 0.2;
  return walls.map((w) => ({ type: "polygon", points: stripAround(w.c, half) }));
}

/** Круг под токеном — по сохранённому месту: у едущего токена x и y промежуточные. */
export function tokenShape(td) {
  const p = td._source ?? td, g = td.parent.grid;
  const w = p.width * (g.sizeX ?? g.size), h = p.height * (g.sizeY ?? g.size);
  return { type: "ellipse", x: p.x + w / 2, y: p.y + h / 2, radiusX: w / 2, radiusY: h / 2, rotation: 0 };
}

/* ────────────────────── Форма идёт за стеной и размером ───────────────────── */

function zonesOf(scene) {
  return scene.regions.contents.flatMap((r) => r.behaviors.filter((b) => b.type === BEHAVIOR_TYPE));
}
const isKeeper = () => game.users.activeGM?.id === game.user.id;
const fail = (e) => console.error("burn-cinema | осмотр: форма зоны", e);

export function registerTargetHooks() {
  Hooks.on("updateWall", (wall, changed) => {
    if (!changed.c || !isKeeper()) return;
    for (const b of zonesOf(wall.parent)) {
      const walls = wallsOf(b);
      if (walls.includes(wall)) b.parent.update({ shapes: wallShapes(walls, wall.parent) }).catch(fail);
    }
  });
  // Перенос ядро отработает само, а размер круга — нет
  Hooks.on("updateToken", (td, changed) => {
    if (!("width" in changed || "height" in changed) || !isKeeper()) return;
    for (const b of zonesOf(td.parent)) {
      if (tokenOf(b) === td) b.parent.update({ shapes: [tokenShape(td)] }).catch(fail);
    }
  });
}

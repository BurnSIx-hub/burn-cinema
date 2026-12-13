/** 🔥 Осмотр — зоны сцены: общие вопросы о них, новые зоны и картинка места для окна ГМа. */

import { MODULE_ID, BEHAVIOR_TYPE, FLAG_SEEN, TARGET, DEFAULTS, normalizeSystem, newTextKey } from "./logic.mjs";
import { wallsOf, tokenOf, wallShapes, tokenShape } from "./targets.mjs";

const L = (k) => game.i18n.localize(`BURNINSPECT.${k}`);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

const ZONE_COLOR = "#f3c76b";
/** С этого начинаются имена регионов, которые завёл модуль. */
export const MARK = "🔍 ";

export const zonesOnScene = () => (canvas?.scene?.regions.contents ?? []).flatMap((r) => r.behaviors.filter((b) => b.type === BEHAVIOR_TYPE));
export const nameOf = (b) => normalizeSystem(b.system).title || b.parent.name.replace(MARK, "");

/** Кто проверяет навык: у группы и повозки навыков нет — за них персонаж игрока. */
export const checkerOf = (actor, user) => [actor, user.character].find((a) => a?.system?.skills) ?? actor ?? user.character ?? null;

/** Этажи v14: зона другого этажа токену недоступна. */
export function sameLevel(region, tokenDoc) {
  const lvl = tokenDoc ? (tokenDoc._source?.level ?? tokenDoc.level ?? null) : null;
  return !lvl || region.includedInLevel(lvl);
}

export const regionPolys = (region) => (region.polygons ?? []).map((p) => ({ points: p.points, isPositive: p.isPositive }));

/** Что помнит зона о персонаже. */
export const zoneSeen = (behavior, key) => behavior.getFlag(MODULE_ID, FLAG_SEEN)?.[key] ?? null;

/* ─────────────────────────────── Новые зоны ─────────────────────────────── */

function levelsForNew() {
  const scene = canvas.scene;
  return !scene?.levels || scene.levels.size < 2 || !canvas.level ? [] : [canvas.level.id];
}

export const behaviorData = (system = {}) => ({
  type: BEHAVIOR_TYPE, name: L("BehaviorName"), system: normalizeSystem({ ...system, textKey: newTextKey() })
});

async function createZone({ shapes, system = {}, label = "", attachment }) {
  const [region] = await canvas.scene.createEmbeddedDocuments("Region", [{
    name: `${MARK}${system.title || label || L("Thing")}`,
    color: ZONE_COLOR, shapes, levels: levelsForNew(),
    visibility: CONST.REGION_VISIBILITY.LAYER,
    behaviors: [behaviorData(system)],
    ...(attachment ? { attachment } : {})
  }]);
  return region?.behaviors.contents[0] ?? null;
}

/** Прямоугольник по тайлу: тайл v14 стоит серединой (texture.anchor 0.5). */
const shapeFromTile = (t) => ({
  type: "rectangle", x: t.x, y: t.y, width: t.width, height: t.height,
  anchorX: t.texture?.anchorX ?? 0.5, anchorY: t.texture?.anchorY ?? 0.5, rotation: t.rotation ?? 0
});

/** Стены, двери и тела смотрят вблизи: по умолчанию с соседней клетки. */
const reach = () => canvas.scene.grid.distance || DEFAULTS.range;

function forWall(w) {
  // Тайная дверь для игроков — стена: так её и зовём
  const kind = w.door === CONST.WALL_DOOR_TYPES.DOOR ? TARGET.DOOR : TARGET.WALL;
  return createZone({
    shapes: wallShapes([w], canvas.scene),
    system: { title: L(`Kind.${kind}`), range: reach(), target: { kind, walls: [w.id] } }
  });
}

/** Новая зона по выбранному на карте; для «места» — по точке сцены. */
export const MAKE = {
  tile: (t) => {
    // Название предмета — только из имени тайла; имя файла идёт лишь в имя региона,
    // чтобы ГМ узнал зону в списке, а игрок не увидел «дом_дерево_3».
    const file = decodeURIComponent(t.texture?.src?.split("/").pop()?.replace(/[?#].*$/, "").replace(/\.[^.]+$/, "") ?? "");
    return createZone({ shapes: [shapeFromTile(t)], system: { title: (t.name ?? "").trim() }, label: file.replace(/[_-]+/g, " ").trim() });
  },
  point: (p) => {
    const s = canvas.dimensions.size;
    return createZone({ shapes: [{ type: "rectangle", x: p.x, y: p.y, width: s, height: s, anchorX: 0.5, anchorY: 0.5, rotation: 0 }] });
  },
  wall: forWall,
  door: forWall,
  token: (t) => {
    // Имя, которого игрок над токеном не видит, в название само не попадает
    const { HOVER, ALWAYS } = CONST.TOKEN_DISPLAY_MODES;
    return createZone({
      shapes: [tokenShape(t)], attachment: { token: t.id }, label: t.name,
      system: { title: [HOVER, ALWAYS].includes(t.displayName) ? t.name : "", range: reach(), target: { kind: TARGET.TOKEN, walls: [] } }
    });
  }
};

/** Зона, которая уже стоит у этой стены или токена: вторую на то же место не заводим. */
export function zoneFor(kind, doc) {
  if (kind === "token") return zonesOnScene().find((b) => tokenOf(b) === doc);
  if (kind === "wall" || kind === "door") return zonesOnScene().find((b) => wallsOf(b).includes(doc));
  return null;
}

/* ───────────────────────────── Кусочек карты ────────────────────────────── */

const still = (src) => !!src && !/\.(webm|mp4|m4v|ogv)(\?|$)/i.test(src);
const route = (src) => foundry.utils.getRoute(src);
const cssUrl = (src) => `url('${route(src).replace(/['\\\n]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`)}')`;

/**
 * Карта вокруг зоны: фон, тайлы, токен и контур.
 * @param {RegionBehavior} behavior
 * @param {number} w — размер картинки
 * @param {number} h
 * @param {object} opts — cy: на какой высоте середина зоны; room: высота, в которую
 *   зона должна войти; cells: сколько клеток видно по ширине, не меньше
 * @returns {{html: string, bottom: number}} bottom — низ зоны в точках картинки
 */
export function cropMap(behavior, w, h, { cy = h / 2, room = h, cells = 2 } = {}) {
  const region = behavior.parent, b = region.bounds, d = canvas.dimensions;
  if (!b?.width) return { html: "", bottom: cy };
  const span = Math.max(d.size * cells, b.width * 1.5, (b.height * 1.5 * w) / room);
  const k = w / span;
  const x0 = b.x + b.width / 2 - span / 2, y0 = b.y + b.height / 2 - cy / k;
  const px = (v) => `${Math.round(v * k * 10) / 10}px`;
  const layers = [];

  const bg = canvas.level?.background?.src ?? canvas.scene.firstLevel?.background?.src;
  if (still(bg)) {
    layers.push(`<div style="background:${esc(cssUrl(bg))} ${px(d.sceneX - x0)} ${px(d.sceneY - y0)} / ${px(d.sceneWidth)} ${px(d.sceneHeight)} no-repeat"></div>`);
  }

  const inside = (r) => r.x < x0 + span && r.x + r.width > x0 && r.y < y0 + h / k && r.y + r.height > y0;
  const tiles = canvas.tiles.placeables.filter((t) => t.document.viewed !== false && !t.document.hidden && still(t.document.texture.src) && inside(t.bounds));
  tiles.sort((a, c) => (a.document.elevation - c.document.elevation) || (a.document.sort - c.document.sort));
  for (const { document: t } of tiles.slice(-12)) {
    const ax = t.texture.anchorX ?? 0.5, ay = t.texture.anchorY ?? 0.5;
    layers.push(`<img alt="" src="${esc(route(t.texture.src))}" style="left:${px(t.x - t.width * ax - x0)};top:${px(t.y - t.height * ay - y0)};width:${px(t.width)};height:${px(t.height)};rotate:${t.rotation}deg;transform-origin:${ax * 100}% ${ay * 100}%;opacity:${t.alpha}">`);
  }

  const td = tokenOf(behavior);
  if (td && still(td.texture.src)) {
    const s = tokenShape(td);
    layers.push(`<img alt="" src="${esc(route(td.texture.src))}" style="left:${px(s.x - s.radiusX - x0)};top:${px(s.y - s.radiusY - y0)};width:${px(s.radiusX * 2)};height:${px(s.radiusY * 2)};object-fit:contain;scale:${td.texture.scaleX} ${td.texture.scaleY};rotate:${td.lockRotation ? 0 : td.rotation}deg">`);
  }

  const at = (v, i) => Math.round((v - (i % 2 ? y0 : x0)) * k * 10) / 10;
  const path = (region.polygons ?? []).map((p) => `M${p.points.map(at).join(" ")}Z`).join("");
  layers.push(`<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><path d="${path}" fill-rule="evenodd"/></svg>`);
  return { html: `<div class="bim-map">${layers.join("")}</div>`, bottom: (b.y + b.height - y0) * k };
}

/**
 * 🔥 Осмотр — блик для внимательных: предмет вспыхивает у того, чей персонаж
 * подошёл близко и достаточно внимателен.
 *
 * Порог и расстояние лежат с текстами в файле ГМа, поэтому следит за шагами
 * активный ГМ, а игроку уходит только «вот это блеснуло». Видно ли предмет
 * сквозь стены и темноту, решает уже клиент игрока: его зрения ГМ не знает.
 */

import { MODULE_ID, BEHAVIOR_TYPE, TARGET, normalizeSystem, memoryKey, pathDistance, pxToUnits } from "./logic.mjs";
import { loadStore, getSecret } from "./store.mjs";
import { currentState, tokenOf } from "./targets.mjs";
import { checkerOf, sameLevel, regionPolys, zoneSeen } from "./zones.mjs";

const near = new Set();   // «зона|токен»: токен уже рядом, снова блеснёт, когда вернётся
const looked = new Set(); // «зона|персонаж»: осмотрено; память зоны «каждый раз заново» этого не хранит

const lookedKey = (behavior, key) => `${behavior.uuid}|${key}`;
/** Зону осмотрели: дальше не блестит. */
export const noteLooked = (behavior, key) => looked.add(lookedKey(behavior, key));
/** Осмотры зоны забыты: блестит снова. */
export function forgetLooked(uuid) {
  for (const set of [looked, near]) for (const k of set) if (k.startsWith(`${uuid}|`)) set.delete(k);
}

const centerOf = (p, grid) => ({ x: p.x + (p.width * (grid.sizeX ?? grid.size)) / 2, y: p.y + (p.height * (grid.sizeY ?? grid.size)) / 2 });

/**
 * Пройденное — кусками из точек середины токена. Телепорт и перенос токена Мастером
 * путь рвут: мимо того, что лежит между точками, персонаж не проходил.
 */
function walked(td, { origin, passed }) {
  const at = (p) => centerOf({ width: td.width, height: td.height, ...p }, td.parent.grid);
  const parts = [[at(origin)]];
  for (const p of passed?.waypoints ?? []) {
    if (CONFIG.Token.movement.actions[p.action]?.teleport) parts.push([at(p)]);
    else parts.at(-1).push(at(p));
  }
  return parts.length > 1 && parts[0].length === 1 ? parts.slice(1) : parts;
}

/** Токен прошёл путь parts (см. walked). */
async function check(td, parts) {
  if (game.users.activeGM?.id !== game.user.id || td.hidden || !td.actor) return;
  const scene = td.parent;
  const players = game.users.filter((u) => u.active && !u.isGM && (!u.viewedScene || u.viewedScene === scene.id) && td.testUserPermission(u, "OWNER"));
  if (!players.length) return;
  await loadStore();
  for (const region of scene.regions) for (const behavior of region.behaviors) {
    if (behavior.type !== BEHAVIOR_TYPE || behavior.disabled) continue;
    const sys = normalizeSystem(behavior.system);
    const { glint } = getSecret(sys.textKey);
    if (!glint || !sameLevel(region, td) || !currentState(behavior)) continue;
    const body = sys.target.kind === TARGET.TOKEN ? tokenOf(behavior) : null;
    if (sys.target.kind === TARGET.TOKEN && (!body || body.hidden || body === td)) continue;

    const polys = regionPolys(region), { size, distance } = scene.grid;
    const within = (points) => pxToUnits(pathDistance(points, polys, size / 2), size, distance) <= glint.range + 1e-6;
    const mark = `${behavior.uuid}|${td.id}`, was = near.has(mark), now = within(parts.at(-1).slice(-1));
    if (now) near.add(mark); else near.delete(mark);
    const tell = (users, on) => users.length && game.socket.emit(`module.${MODULE_ID}`,
      { type: "inspect.glint", behaviorUuid: behavior.uuid, tokenId: td.id, on, near: now }, { recipients: users.map((u) => u.id) });
    if (was) {
      if (!now) tell(players, false);
      continue;
    }
    if (!now && !parts.some(within)) continue;
    tell(players.filter((u) => {
      const actor = checkerOf(td.actor, u);
      const key = memoryKey({ actorId: actor?.id, tokenId: td.id, userId: u.id });
      return (actor?.system?.skills?.prc?.passive ?? 0) >= glint.dc && !zoneSeen(behavior, key) && !looked.has(lookedKey(behavior, key));
    }), true);
  }
}

const fail = (e) => console.error(`${MODULE_ID} | осмотр: блик`, e);

export function registerGlint() {
  if (!game.user.isGM) return;
  Hooks.on("moveToken", (td, movement) => void check(td, walked(td, movement)).catch(fail));
  Hooks.on("createToken", (td) => void check(td, [[centerOf(td._source, td.parent.grid)]]).catch(fail));
  Hooks.on("deleteToken", (td) => { for (const k of near) if (k.endsWith(`|${td.id}`)) near.delete(k); });
}

/* ───────────────────────────── Сама искра ───────────────────────────────── */

const star = (x, y, r) => {
  const R = r * 1.35, q = r * 0.07;
  return `<g transform="translate(${x} ${y})"><g><circle r="${r * 1.5}" fill="url(#burn-glint-halo)"/>
    <path d="M0 ${-R}C0 ${-q} ${q} 0 ${r} 0C${q} 0 0 ${q} 0 ${R}C0 ${q} ${-q} 0 ${-r} 0C${-q} 0 0 ${-q} 0 ${-R}Z" fill="#fffdf2"/>
    <circle r="${r * 0.11}" fill="#fff"/></g></g>`;
};
const FRAMES = [
  { transform: "scale(0) rotate(-35deg)", opacity: 0 },
  { transform: "scale(1) rotate(0deg)", opacity: 1, offset: 0.38 },
  { transform: "scale(.86) rotate(8deg)", opacity: 1, offset: 0.55 },
  { transform: "scale(0) rotate(40deg)", opacity: 0 }
];

/**
 * Две звёздочки на предмете размером w × h экранных точек, k — их размер.
 * @returns {{el: HTMLElement, done: Promise}}
 */
export function makeGlint(w, h, k) {
  const el = document.createElement("div");
  el.className = "burn-inspect-glint";
  el.innerHTML = `<svg width="${w}" height="${h}" aria-hidden="true"><defs><radialGradient id="burn-glint-halo">
    <stop offset="0" stop-color="#fff3c4" stop-opacity=".9"/><stop offset=".22" stop-color="#ffdf8a" stop-opacity=".62"/>
    <stop offset=".55" stop-color="#ffcf60" stop-opacity=".24"/><stop offset="1" stop-color="#ffcf60" stop-opacity="0"/></radialGradient></defs>
    ${star(w * 0.8, h * 0.16, 36 * k)}${star(w * 0.27, h * 0.7, 19 * k)}</svg>`;
  const play = () => Promise.allSettled([...el.querySelectorAll("g > g")].map((g, i) =>
    g.animate(FRAMES, { duration: 950, delay: i * 330, fill: "both", easing: "ease-in-out" }).finished));
  return { el, play };
}

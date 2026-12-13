/**
 * 🔥 Добыча — обыск тел.
 *
 * Игрок наводит курсор на тело: курсор становится мешочком (нож — разделка,
 * серый — далеко), тело подсвечивается. Щелчок открывает кожаное окно с
 * вещами. Содержимое живёт в файле ГМа (store.mjs); игроку уходит только
 * то, что он уже видит. Всё решает клиент активного ГМа:
 *   loot.open / loot.roll / loot.take (игрок → ГМ) → loot.view (ГМ → игрок).
 */

import {
  MODULE_ID, FLAG, newKey, isKey, normalizeRecord, visibleItems, coinsLeft, isVisible,
  applyRoll, rollBroken, publicState, bodyMode, splitCoins, squaresBetween, itemForActor, rarityOf, resetRecord
} from "./logic.mjs";
import { loadStore, getRecord, mutate, tabOfKey } from "./store.mjs";
import { openPanel, closePanel, panelToken, panelNotice, coinImg } from "./panel.mjs";
import { openLootManager, refreshManager } from "./manager.mjs";
import { openScatter } from "./scatter.mjs";
import { registerDrag, moveTo } from "./drag.mjs";
import { drawBadge, drawAllBadges } from "./badge.mjs";
import { registerLook, askLook, openLooks } from "./chooser.mjs";
import { CONTEST } from "./scatter-logic.mjs";
import { claim, answer, needsContest, contestOf, claimFaces, dropUser, dropBody, showAsk, closeAsk, closeAllAsks } from "./contest.mjs";
import { claimSkillRoll } from "../../scripts/roll-check.mjs";
import { claimTab, isMainTab } from "../../scripts/one-tab.mjs";

const SOCKET = `module.${MODULE_ID}`;
const L = (k) => game.i18n.localize(`BURNLOOT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNLOOT.${k}`, d);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
const CURSORS = ["burn-loot-cursor", "burn-loot-cursor-far", "burn-loot-cursor-skin"];

export const skillLabel = (k) => {
  const v = globalThis.CONFIG?.DND5E?.skills?.[k];
  return v ? game.i18n.localize(v.label) : k;
};

/* ═══════════════════════════════ Тела ═══════════════════════════════════ */

/** Добычу ведёт один ГМ и одна его вкладка. */
const isKeeper = () => game.users.activeGM?.id === game.user.id && isMainTab();

const lootFlag = (td) => td?.flags?.[MODULE_ID]?.[FLAG] ?? null;

export function isLootable(td) {
  const a = td?.actor;
  return !!a && a.type === "npc" && !a.hasPlayerOwner;
}

export function isDead(td) {
  const a = td?.actor;
  if (!a) return false;
  const defeated = CONFIG.specialStatusEffects?.DEFEATED;
  if (defeated && a.statuses?.has(defeated)) return true;
  if (td.combatant?.isDefeated) return true;
  const hp = a.system?.attributes?.hp;
  return !!hp && Number(hp.max) > 0 && Number(hp.value) <= 0;
}

/**
 * Рамка токена в пикселях сцены — по сохранённому месту (_source).
 * td.x и object.bounds едут вместе с анимацией, а в фоновой вкладке она
 * стоит: ГМ со свёрнутым Foundry видел героя там, откуда тот ушёл.
 */
function rectOf(td) {
  const p = td._source ?? td, g = td.parent.grid;
  return { x: p.x, y: p.y, width: p.width * (g.sizeX ?? g.size), height: p.height * (g.sizeY ?? g.size) };
}
const levelOf = (td) => td._source?.level ?? td.level ?? null;

/** Токен, которым игрок обыскивает: выделенный, свой персонаж, иначе ближайший свой. */
function pickToken(point) {
  const own = (t) => t.document.isOwner && t.actor && t.actor.type !== "npc";
  const controlled = canvas.tokens.controlled.filter(own);
  if (controlled.length) return controlled[0];
  const char = game.user.character;
  const ct = char && canvas.tokens.placeables.find((t) => t.actor?.id === char.id);
  if (ct) return ct;
  const mine = canvas.tokens.placeables.filter(own);
  const d = (t) => Math.hypot(t.center.x - point.x, t.center.y - point.y);
  return mine.sort((a, b) => d(a) - d(b))[0] ?? null;
}

function near(bodyTd, tokenTd) {
  // Этажи v14: сквозь перекрытие не дотянуться.
  const a = levelOf(bodyTd), b = levelOf(tokenTd);
  if (a && b && a !== b) return false;
  const range = Number(game.settings.get(MODULE_ID, "lootRange")) || 0;
  if (!range) return true;
  return squaresBetween(rectOf(bodyTd), rectOf(tokenTd), bodyTd.parent.grid.size) <= range;
}

function bodyAt(point) {
  const hits = canvas.tokens.placeables.filter((t) =>
    lootFlag(t.document) && t.visible && t.bounds.contains(point.x, point.y) && isLootable(t.document) && isDead(t.document));
  hits.sort((a, b) => (a.w * a.h - b.w * b.h) || ((b.document.sort ?? 0) - (a.document.sort ?? 0)));
  for (const t of hits) {
    const me = pickToken(point);
    const mode = bodyMode(lootFlag(t.document), me?.actor?.id ?? game.user.character?.id);
    if (mode) return { token: t, me, mode, far: !me || !near(t.document, me.document) };
  }
  return null;
}

/* ═════════════════════════════ Наведение ════════════════════════════════ */

const st = { hover: null, gfx: null, down: null, pulse: 0, last: null };

function eligible(ev) {
  if (game.user.isGM || !canvas?.ready || !canvas.scene) return false;
  if (canvas.activeLayer !== canvas.tokens) return false;
  return !(ev?.type === "pointermove" && ev.buttons);
}

function setHover(hit) {
  if (!hit && !st.hover) return;
  const view = canvas.app?.view;
  const cls = !hit ? null : hit.far ? CURSORS[1] : hit.mode === "skin" ? CURSORS[2] : CURSORS[0];
  if (view) for (const c of CURSORS) view.classList.toggle(c, c === cls);
  st.hover = hit;
  if (!hit) st.gfx?.clear();
}

function draw() {
  const h = st.hover;
  if (!h) return;
  if (h.token.destroyed) return setHover(null);
  if (!st.gfx || st.gfx.destroyed || !st.gfx.parent) {
    st.gfx = new PIXI.Graphics();
    st.gfx.eventMode = "none";
    st.gfx.zIndex = 1000;
    (canvas.interface ?? canvas.stage).addChild(st.gfx);
  }
  st.pulse += 0.07;
  const g = st.gfx, b = h.token.bounds;
  const a = (h.far ? 0.35 : 0.6) + 0.2 * Math.sin(st.pulse);
  const w = Math.max(2, 2.5 / (canvas.stage.scale.x || 1));
  const color = h.far ? 0x9a9a9a : 0xe8c070;
  const r = Math.min(b.width, b.height) / 2 + w;
  g.clear();
  for (const [k, al] of [[5, 0.12], [3, 0.22], [1, 1]]) {
    g.lineStyle({ width: w * k, color, alpha: a * al });
    g.drawCircle(b.x + b.width / 2, b.y + b.height / 2, r);
  }
}

const pointOf = (ev) => canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });

function onMove(ev) {
  setHover(eligible(ev) ? bodyAt(pointOf(ev)) : null);
}
function onDown(ev) {
  if (ev.button !== 0) return;
  closePanel();
  st.down = eligible() ? { x: ev.clientX, y: ev.clientY, t: performance.now(), id: st.hover?.token.id } : null;
}
function onUp(ev) {
  const d = st.down;
  st.down = null;
  if (!d?.id || ev.button !== 0 || !eligible()) return;
  if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 6 || performance.now() - d.t > 700) return;
  const hit = bodyAt(pointOf(ev));
  if (hit?.token.id === d.id) requestOpen(hit);
}

function attach() {
  const view = canvas.app?.view;
  if (!view || view._burnLoot || game.user.isGM) return;
  view._burnLoot = true;
  view.addEventListener("pointermove", onMove);
  view.addEventListener("pointerdown", onDown);
  view.addEventListener("pointerup", onUp);
  view.addEventListener("pointerleave", () => setHover(null));
  canvas.app.ticker.add(draw);
}

/* ═════════════════════════════ Игрок → ГМ ═══════════════════════════════ */

function send(type, data) {
  const gm = game.users.activeGM;
  if (!gm) {
    if (type !== "loot.close") ui.notifications.warn(L("NoGM"));
    return false;
  }
  game.socket.emit(SOCKET, { type, ...data }, { recipients: [gm.id] });
  return true;
}

/** Одно и то же не показываем стопкой. */
const said = new Map();
function say(key) {
  const now = Date.now();
  if (now - (said.get(key) ?? 0) < 3000) return;
  said.set(key, now);
  const n = Number(game.settings.get(MODULE_ID, "lootRange")) || 0;
  const text = key !== "TooFar" ? L(key) : n > 1 ? LF("TooFarN", { n }) : L("TooFar");
  ui.notifications.info(text);
}

function requestOpen({ token, me, far }) {
  if (!me) return ui.notifications.warn(L("NeedToken"));
  if (far) return say("TooFar");
  send("loot.open", { body: token.document.uuid, tokenId: me.id });
}

/** Действия окна игрока. */
const actions = {
  take: (view, id) => send("loot.take", { body: view.body, tokenId: view.tokenId, item: id }),
  roll: async (view, ev) => {
    const actor = canvas.scene?.tokens.get(view.tokenId)?.actor;
    if (!actor?.rollSkill) return ui.notifications.warn(L("NeedToken"));
    const rolls = await actor.rollSkill({ skill: view.check.skill, event: ev }, {}, {
      data: { flavor: LF(view.harvest ? "FlavorHarvest" : "FlavorSearch", { skill: skillLabel(view.check.skill), name: view.name }) }
    });
    const roll = Array.isArray(rolls) ? rolls[0] : rolls;
    if (roll) send("loot.roll", { body: view.body, tokenId: view.tokenId, total: roll.total });
  }
};

/* ═════════════════════════════ Сторона ГМа ══════════════════════════════ */

const viewers = new Map(); // bodyUuid → Map(userId → tokenId)

function shownItem(it) {
  const hide = it.unident;
  const rarity = hide ? "" : rarityOf(it.data);
  const CR = CONFIG.DND5E?.itemRarity ?? {};
  let sub = "";
  if (it.clue) sub = L("Clue");
  else if (hide) sub = L("Unidentified");
  else if (it.broken) sub = L("Broken");
  else if (rarity && rarity !== "common") sub = game.i18n.localize(CR[rarity]?.label ?? CR[rarity] ?? "");
  return {
    id: it.id, img: it.data.img || "icons/svg/item-bag.svg", qty: it.qty, sub,
    name: hide ? unidentName(it) : it.data.name ?? "", kind: hide || it.clue ? "" : kindOf(it.data), rarity, clue: it.clue
  };
}

const unidentName = (it) => it.data.system?.unidentified?.name || L("UnidentName");

/** Что за вещь одним словом: «зелье», «оружие». У неопознанного не показываем. */
function kindOf(d) {
  const D = CONFIG.DND5E ?? {}, t = d.system?.type?.value;
  const sub = { consumable: D.consumableTypes, equipment: D.equipmentTypes, loot: D.lootTypes, tool: D.toolTypes }[d.type]?.[t];
  const label = sub?.label ?? sub ?? CONFIG.Item.typeLabels?.[d.type] ?? "";
  return typeof label === "string" ? game.i18n.localize(label).toLocaleLowerCase(game.i18n.lang) : "";
}

/** Пакет для игрока: только то, что ему уже видно. */
function buildView(td, rec, actor, tokenId) {
  const flag = lootFlag(td);
  const tried = rec.harvest ? Object.keys(flag?.tried ?? {}).length > 0 : !!flag?.tried?.[actor.id];
  const locked = rec.harvest && rec.check.on && !tried;
  return {
    body: td.uuid, tokenId, sceneId: td.parent.id, bodyId: td.id, name: td.name, harvest: rec.harvest,
    coins: locked ? 0 : coinsLeft(rec), den: rec.coins.den, split: rec.split,
    items: locked ? [] : visibleItems(rec).map((it) => ({ ...shownItem(it), faces: claimFaces(td.uuid, it.id) })),
    check: rec.check.on ? { skill: rec.check.skill, tried } : null
  };
}

export function pushViews(td, rec, extra = {}) {
  for (const [userId, tokenId] of viewers.get(td.uuid) ?? []) {
    const user = game.users.get(userId);
    const actor = td.parent.tokens.get(tokenId)?.actor;
    if (!user?.active || !actor) continue;
    game.socket.emit(SOCKET, {
      type: "loot.view", data: buildView(td, rec, actor, tokenId), ...(extra[userId] ?? {})
    }, { recipients: [userId] });
  }
}

/** Что спору нужно от обыска. */
const contestDeps = {
  shown: shownItem,
  deliver: (td, key, actor, res) => deliver(td, key, actor, res),
  report: async (td, actor, res) => { if (game.settings.get(MODULE_ID, "lootChat")) await report(td, actor, res); },
  changed: async (td, rec = null) => {
    const key = lootFlag(td)?.key;
    // Пока шла выдача, запись могла уйти вперёд: берём нынешнюю, а не свою.
    const r = getRecord(key) ?? rec;
    if (!r || !td.parent?.tokens.has(td.id)) return;
    if (rec) await syncFlag(td, key, r);
    pushViews(td, r);
    refreshManager();
  }
};

async function onAnswer(msg, senderId) {
  if (typeof msg.id === "string") answer(msg.id, senderId, msg.want === true);
}

/** Проверка запроса на клиенте ГМа: права, смерть, дистанция. */
function authorize(msg, senderId) {
  const user = game.users.get(senderId);
  const td = typeof msg.body === "string" ? fromUuidSync(msg.body) : null;
  const flag = lootFlag(td);
  if (!user || user.isGM || td?.documentName !== "Token" || !isKey(flag?.key) || td.hidden) return null;
  if (!isLootable(td) || !isDead(td)) return null;
  const tokenDoc = td.parent.tokens.get(msg.tokenId);
  if (!tokenDoc?.actor || !tokenDoc.testUserPermission(user, "OWNER") || tokenDoc.actor.type === "npc") return null;
  if (!near(td, tokenDoc)) return { deny: "TooFar", user };
  return { user, td, flag, tokenDoc, actor: tokenDoc.actor };
}

const note = (user, key) => game.socket.emit(SOCKET, { type: "loot.note", key }, { recipients: [user.id] });

/**
 * isUndo — единственный способ не попасть в историю Ctrl+Z: без него ГМ отменял
 * обыск игрока вместо своего последнего действия.
 */
export const QUIET = Object.freeze({ isUndo: true });

/** Чего не хватает флагу токена: публичная часть записи. null — всё на месте. */
export function flagChanges(td, key, rec, more = {}) {
  const want = publicState(key, rec);
  const cur = lootFlag(td) ?? {};
  const upd = {};
  for (const [k, v] of Object.entries(want)) if (cur[k] !== v) upd[`flags.${MODULE_ID}.${FLAG}.${k}`] = v;
  Object.assign(upd, more);
  return Object.keys(upd).length ? upd : null;
}

/** Записать публичную часть; ключ и «кто уже искал» сохраняются. */
export async function syncFlag(td, key, rec, more = {}) {
  const upd = flagChanges(td, key, rec, more);
  if (upd) await td.update(upd, { ...QUIET });
}

async function onOpen(msg, senderId) {
  const a = authorize(msg, senderId);
  if (!a) return;
  if (a.deny) return note(a.user, a.deny);
  const { td, flag, user, actor, tokenDoc } = a;
  await loadStore();
  let rec = getRecord(flag.key);
  if (!rec) return note(user, "Empty");
  if (!rec.equip.rolled) {
    rec = await mutate((all) => {
      if (!all[flag.key]) return null;
      const r = rollBroken(all[flag.key]);
      return (all[flag.key] = r.rec);
    });
  }
  if (!rec) return note(user, "Empty");
  if (!viewers.has(td.uuid)) viewers.set(td.uuid, new Map());
  viewers.get(td.uuid).set(user.id, tokenDoc.id);
  game.socket.emit(SOCKET, { type: "loot.view", open: true, data: buildView(td, rec, actor, tokenDoc.id) }, { recipients: [user.id] });
}

async function onRoll(msg, senderId) {
  const a = authorize(msg, senderId);
  if (!a) return;
  if (a.deny) return note(a.user, a.deny);
  const { td, flag, user, actor } = a;
  const total = Number(msg.total);
  if (!Number.isFinite(total)) return;
  await loadStore();
  const skill = getRecord(flag.key)?.check.skill;
  if (!skill) return;
  // Итог из пакета — только если такой бросок есть в чате.
  if (!(await claimSkillRoll({ userId: user.id, actorId: actor.id, skill, total }))) {
    gmLine(LF("GmRollMissing", { who: actor.name, total }));
    return note(user, "RollMissing");
  }
  const res = await mutate((all) => {
    const rec = all[flag.key];
    if (!rec || !rec.check.on) return null;
    const tried = lootFlag(td)?.tried ?? {};
    if (rec.harvest ? Object.keys(tried).length : tried[actor.id]) return null;
    const r = applyRoll(rec, total);
    all[flag.key] = r.rec;
    return r;
  });
  if (!res) return;
  await syncFlag(td, flag.key, res.rec, { [`flags.${MODULE_ID}.${FLAG}.tried.${actor.id}`]: true });
  const n = res.found.length;
  let text;
  if (res.rec.harvest) text = res.spoiled.length ? LF("HarvestSpoiled", { n, bad: res.spoiled.length }) : LF("HarvestDone", { n });
  else text = n || res.coins ? L("FoundMore") : L("FoundNothing");
  pushViews(td, res.rec, { [user.id]: { notice: text } });
  gmLine(LF("GmRoll", { who: actor.name, name: td.name, total, n, bad: res.spoiled.length, coins: res.coins }));
  refreshManager();
}

/** Персонажи для дележа: назначенные активным игрокам. */
function partyActors() {
  return game.users.filter((u) => u.active && !u.isGM && u.character).map((u) => u.character.id);
}

const STACK = new Set(["consumable", "loot"]);

/** Выдать вещи. В given попадают id выданных записей — даже если дальше упало. */
async function giveItems(actor, list, given = new Set()) {
  const updates = [], creates = [], stacked = [], lootIds = new Map();
  for (const it of list) {
    const d = itemForActor(it, { brokenSuffix: L("BrokenSuffix"), unidentName: L("UnidentName") });
    d._id = foundry.utils.randomID(); // свой id: по нему видно, какие вещи дошли
    lootIds.set(d._id, it.id);
    const same = STACK.has(d.type) && !it.unident && !it.clue && !it.broken
      ? actor.items.find((x) => x.type === d.type && x.name === d.name && x.img === d.img
        && x.system.identified !== false && !x.system.container
        && (x.system.rarity ?? "") === rarityOf(d) && !x.system.uses?.spent && !(d.system.uses?.spent > 0))
      : null;
    if (same) {
      const u = updates.find((x) => x._id === same.id);
      if (u) u["system.quantity"] += it.qty;
      else updates.push({ _id: same.id, "system.quantity": (same.system.quantity ?? 1) + it.qty });
      stacked.push(it.id);
    } else creates.push(d);
  }
  if (creates.length) {
    const made = await actor.createEmbeddedDocuments("Item", creates, { keepId: true });
    for (const x of made) if (lootIds.has(x.id)) given.add(lootIds.get(x.id));
    if (made.length !== creates.length) throw new Error("создание вещей отменено другим модулем");
  }
  if (updates.length) {
    await actor.updateEmbeddedDocuments("Item", updates);
    for (const id of stacked) given.add(id);
  }
}

/** Раздать монеты. done.paid — сколько уже дошло, даже если дальше упало. */
async function giveCoins(taker, shares, den, done = { paid: 0 }) {
  for (const [id, n] of Object.entries(shares)) {
    // Несвязанный актёр токена не лежит в game.actors — его доля идёт ему напрямую.
    const actor = id === taker.id ? taker : game.actors.get(id);
    if (!actor) continue;
    const cur = Number(actor.system?.currency?.[den] ?? 0);
    await actor.update({ [`system.currency.${den}`]: cur + n });
    done.paid += n;
  }
}

/** Выдача по одной: два дележа монет разом прочли бы у героя одну и ту же сумму. */
let giving = Promise.resolve();
function give(fn) {
  const p = giving.then(fn);
  giving = p.catch(() => {});
  return p;
}

/**
 * Отдать взятое — уже после записи файла, где оно помечено взятым.
 * Раньше выдача шла до записи, и сбой записи оставлял вещь и у героя, и на теле.
 * Если выдача сорвалась, не дошедшее возвращается на тело, а ошибка летит дальше.
 */
async function deliver(td, key, actor, res) {
  const given = new Set(), done = { paid: 0 };
  try {
    await give(async () => {
      if (res.items.length) await giveItems(actor, res.items, given);
      if (res.coins) await giveCoins(actor, res.shares, res.rec.coins.den, done);
    });
  } catch (err) {
    const back = new Set(res.items.filter((it) => !given.has(it.id)).map((it) => it.id));
    const coins = res.coins - done.paid;
    try {
      const rec = await mutate(async (all) => {
        const r = all[key] ? normalizeRecord(all[key]) : null;
        if (!r) return null;
        for (const it of r.items) if (back.has(it.id)) it.taken = false;
        r.coins.taken = Math.max(0, r.coins.taken - coins);
        all[key] = r;
        return r;
      });
      await contestDeps.changed(td, rec);
    } catch (e) {
      const lost = res.items.filter((it) => back.has(it.id)).map((it) => shownItem(it).name);
      if (coins) lost.push(`${coins} ${den(res.rec.coins.den)}`);
      console.error(`${MODULE_ID} | добыча: не вернул на тело`, lost, e);
      ui.notifications.error(LF("GmLost", { list: lost.join(", ") }), { permanent: true });
    }
    throw err;
  }
}

async function onTake(msg, senderId) {
  const a = authorize(msg, senderId);
  if (!a) return;
  if (a.deny) return note(a.user, a.deny);
  const { td, flag, user, actor, tokenDoc } = a;
  // Взять в обход окна (пакетом из консоли, или окно пережило F5 у ГМа):
  // окно становится открытым, поломка надетого бросается, как при открытии.
  if (!viewers.has(td.uuid)) viewers.set(td.uuid, new Map());
  viewers.get(td.uuid).set(user.id, tokenDoc.id);
  // Под очередью записи: метим взятым и отдаём. Ошибка выдачи отменяет запись.
  const wanted = [];
  const res = await mutate((all) => {
    wanted.length = 0;
    let rec = all[flag.key] ? normalizeRecord(all[flag.key]) : null;
    if (!rec) return null;
    if (!rec.equip.rolled) all[flag.key] = rec = rollBroken(rec).rec;
    const tried = Object.keys(lootFlag(td)?.tried ?? {}).length > 0;
    if (rec.harvest && rec.check.on && !tried) return null;
    const every = msg.item === "all";
    // Ценное не забирают сразу: щелчок — заявка «Хочу».
    const picked = rec.items.filter((it) => isVisible(rec, it) && (every || it.id === msg.item));
    const items = [];
    for (const it of picked) (contestOf(td.uuid, it.id) || needsContest(it, td.parent, user.id) ? wanted : items).push(it);
    const coins = every || msg.item === "coins" ? coinsLeft(rec) : 0;
    if (!items.length && !coins) return { rec, gone: !wanted.length, nothing: true };
    for (const it of items) it.taken = true;
    rec.coins.taken += coins;
    // Несвязанный актёр токена не лежит в game.actors — тогда монеты только ему.
    const linked = game.actors.get(actor.id) === actor;
    const shares = !coins ? {} : linked ? splitCoins(coins, partyActors(), actor.id, rec.split) : { [actor.id]: coins };
    all[flag.key] = rec;
    return { rec, items, coins, shares };
  });
  if (!res) return;
  for (const it of wanted) claim(td, it, user, actor, contestDeps);
  if (res.gone) { pushViews(td, res.rec); return note(user, "Gone"); }
  if (res.nothing) return pushViews(td, res.rec);
  await deliver(td, flag.key, actor, res);
  await contestDeps.changed(td, res.rec);
  if (game.settings.get(MODULE_ID, "lootChat")) await report(td, actor, res);
}

async function report(td, actor, { items, coins, shares, rec }) {
  const rows = items.map((it) => {
    const s = shownItem(it);
    return `<li><img src="${esc(s.img)}"><span class="${s.clue ? "clue" : ""}">${esc(s.name)}${s.qty > 1 ? ` × ${s.qty}` : ""}</span></li>`;
  });
  if (coins) {
    const n = Object.keys(shares).length;
    rows.push(`<li><img src="${coinImg()}"><span>${coins} ${den(rec.coins.den)}${n > 1 ? ` (${L("SplitAmong")}: ${n})` : ""}</span></li>`);
  }
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<div class="burn-loot-chat"><div class="blc-head">${esc(LF("ChatHead", { who: actor.name, name: td.name }))}</div><ul>${rows.join("")}</ul></div>`
  });
}

export const den = (k) => {
  const c = CONFIG.DND5E?.currencies?.[k];
  return game.i18n.localize(c?.abbreviation ?? k);
};

/** Итог броска — только на экране ГМа: шёпот уходит всем клиентам. */
function gmLine(text) {
  ui.notifications.info(`🔥 ${text}`);
}

/* ═════════════════════════════ Сокет и хуки ═════════════════════════════ */

const GM_HANDLERS = { "loot.open": onOpen, "loot.roll": onRoll, "loot.take": onTake, "loot.answer": onAnswer };

/** senderId подставляет сервер, подделать его клиент не может. */
function onSocket(msg, senderId) {
  if (!game.ready) return; // пришедшее во время загрузки ядро повторит
  if (!msg?.type?.startsWith?.("loot.")) return;
  if (GM_HANDLERS[msg.type]) {
    if (!isKeeper()) return;
    return void GM_HANDLERS[msg.type](msg, senderId).catch((e) => {
      console.error(`${MODULE_ID} | добыча`, e);
      ui.notifications.error(LF("GmError", { error: e.message }));
      const user = game.users.get(senderId);
      if (user) note(user, "Error");
    });
  }
  if (msg.type === "loot.close") {
    if (game.user.isGM) viewers.get(msg.body)?.delete(senderId);
    return;
  }
  if (!game.users.get(senderId)?.isGM) return;
  if (msg.type === "loot.view") {
    const v = msg.data;
    if (canvas?.scene?.id !== v.sceneId) return;
    if (!msg.open && panelToken() !== v.body) return;
    const tok = canvas.tokens.get(v.bodyId);
    openPanel(v, actions, tok, () => send("loot.close", { body: v.body }));
    if (msg.notice) panelNotice(msg.notice);
  } else if (msg.type === "loot.ask") {
    if (canvas?.scene?.id === msg.data?.sceneId) showAsk(msg.data, (want) => send("loot.answer", { id: msg.data.id, want }));
  } else if (msg.type === "loot.askClose") {
    closeAsk(msg.id);
  } else if (msg.type === "loot.note") {
    say(String(msg.key));
  } else if (msg.type === "loot.storeChanged" && game.user.isGM) {
    loadStore({ force: true }).then(() => { refreshManager(); drawAllBadges(); }).catch((e) => console.error(`${MODULE_ID} | добыча`, e));
  }
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "lootRange", {
    name: "BURNLOOT.Settings.Range.Name", hint: "BURNLOOT.Settings.Range.Hint",
    scope: "world", config: true, type: Number, default: 1, range: { min: 0, max: 12, step: 1 }
  });
  game.settings.register(MODULE_ID, "lootChat", {
    name: "BURNLOOT.Settings.Chat.Name", hint: "BURNLOOT.Settings.Chat.Hint",
    scope: "world", config: true, type: Boolean, default: true
  });
});

Hooks.once("init", () => {
  registerDrag();
  registerLook();
  game.settings.register(MODULE_ID, "lootGroup", {
    name: "BURNLOOT.Settings.Group.Name", hint: "BURNLOOT.Settings.Group.Hint",
    scope: "world", config: true, type: Boolean, default: false, onChange: () => refreshManager()
  });
  game.settings.register(MODULE_ID, "lootContest", {
    name: "BURNLOOT.Settings.Contest.Name", hint: "BURNLOOT.Settings.Contest.Hint",
    scope: "world", config: true, type: String, default: CONTEST.VALUE, onChange: () => refreshManager(),
    choices: Object.fromEntries([CONTEST.VALUE, CONTEST.ALL].map((v) => [v, `BURNLOOT.Contest.${v}`]))
  });
  game.settings.register(MODULE_ID, "lootContestTime", {
    name: "BURNLOOT.Settings.ContestTime.Name", hint: "BURNLOOT.Settings.ContestTime.Hint",
    scope: "world", config: true, type: Number, default: 20, range: { min: 5, max: 60, step: 5 }
  });
  game.settings.register(MODULE_ID, "lootBadges", {
    name: "BURNLOOT.Settings.Badges.Name", hint: "BURNLOOT.Settings.Badges.Hint",
    scope: "client", config: true, type: Boolean, default: true, onChange: () => drawAllBadges()
  });
  // Наборы вещей и таблицы «Раскидать»: сами по себе ничего игрокам не выдают.
  game.settings.register(MODULE_ID, "lootPacks", { scope: "world", config: false, type: Array, default: [] });
  game.settings.register(MODULE_ID, "lootTables", { scope: "world", config: false, type: Object, default: {} });
});

// До ready: иначе пакеты, пришедшие во время загрузки, пропали бы.
Hooks.once("setup", () => {
  claimTab();
  game.socket.on(SOCKET, onSocket);
});

Hooks.once("ready", () => {
  // У ГМа карточка открывает окно тел, у игрока — выбор вида своего окна.
  (game.burnCinema ??= {}).openLoot = (token) => (game.user.isGM ? openLootManager(token) : openLooks());
  game.burnCinema.loot = { apiVersion: 1, isLootable, isDead, bodyAt, openManager: openLootManager, openScatter, openLooks };
  if (canvas?.ready) attach();
  if (!game.user.isGM) askLook();
  if (game.user.isGM) loadStore().then(drawAllBadges).catch((e) => {
    console.error(`${MODULE_ID} | добыча: хранилище`, e);
    ui.notifications.error(L("StoreError"));
  });
});

// Окно браузера сжали — свои окна не должны уехать за край.
window.addEventListener("resize", () => {
  for (const el of document.querySelectorAll(".burn-loot-panel:not(.bll-demo), #burn-loot-asks")) moveTo(el, el.offsetLeft, el.offsetTop);
});

Hooks.on("canvasReady", attach);
Hooks.on("canvasTearDown", () => { setHover(null); st.gfx = null; closePanel(); closeAllAsks(); });
Hooks.on("userConnected", (user, on) => {
  if (on) return;
  for (const m of viewers.values()) m.delete(user.id);
  dropUser(user.id);
});
for (const h of ["updateToken", "deleteToken"]) Hooks.on(h, (td) => {
  if (st.hover?.token.id === td.id) setHover(null);
  if (h === "updateToken" && td.object) drawBadge(td.object);
  if (h === "deleteToken") { if (panelToken() === td.uuid) closePanel(); viewers.delete(td.uuid); dropBody(td.uuid); }
});

/**
 * Копии токенов несут чужой ключ: у копии своя добыча, нетронутая запись-двойник.
 * Одна запись файла на все копии сразу.
 */
async function rekey(scene, tds) {
  if (!isKeeper() || scene.pack) return; // сцена в компендии хранит ключ своей записи
  const ids = new Set(tds.map((t) => t.id));
  const taken = new Set();
  for (const s of game.scenes) for (const t of s.tokens) {
    const k = lootFlag(t)?.key;
    if (k && !(s === scene && ids.has(t.id))) taken.add(k);
  }
  const twins = [];
  for (const td of tds) {
    const key = lootFlag(td)?.key;
    if (!isKey(key)) continue;
    if (taken.has(key)) twins.push({ td, key, fresh: newKey() });
    taken.add(key);
  }
  if (!twins.length) return;
  try {
    const recs = await mutate((all) => twins.map(({ key, fresh }) => (all[key] ? (all[fresh] = resetRecord(all[key])) : null)), twins.map((t) => t.fresh));
    const { ForcedDeletion, ForcedReplacement } = foundry.data.operators;
    const upd = twins.map(({ td, fresh }, i) => ({
      _id: td.id, [`flags.${MODULE_ID}.${FLAG}`]: recs[i] ? ForcedReplacement.create(publicState(fresh, recs[i])) : ForcedDeletion.create()
    })).filter((u) => scene.tokens.has(u._id));
    if (upd.length) await scene.updateEmbeddedDocuments("Token", upd, { ...QUIET });
  } catch (e) {
    console.error(`${MODULE_ID} | добыча: копия токена`, e);
  }
}

/** Вырезали и вставили на другую сцену — это то же тело, а не копия. */
Hooks.on("pasteToken", (objects, data, { cut: moved } = {}) => {
  if (!moved || objects[0]?.document.parent === canvas.scene) return;
  for (const d of data) if (isKey(d.flags?.[MODULE_ID]?.[FLAG]?.key)) foundry.utils.setProperty(d, `flags.${MODULE_ID}.lootMoved`, true);
});
Hooks.on("createToken", (td) => {
  if (!td.flags?.[MODULE_ID]?.lootMoved) return void rekey(td.parent, [td]);
  if (isKeeper()) td.update({ [`flags.${MODULE_ID}.lootMoved`]: foundry.data.operators.ForcedDeletion.create() }, { ...QUIET });
});
// Копия сцены приходит одним документом, createToken для её токенов не зовётся.
Hooks.on("createScene", (scene) => void rekey(scene, scene.tokens.contents));

Hooks.on("drawToken", (token) => drawBadge(token));
Hooks.on("refreshToken", (token, flags) => { if (flags.refreshSize) drawBadge(token); });

Hooks.on("renderTokenHUD", (app, element) => {
  if (!game.user.isGM) return;
  const td = app.document ?? app.object?.document;
  const root = element instanceof HTMLElement ? element : element?.[0];
  if (!isLootable(td) || !root || root.querySelector(".burn-loot-hud")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "control-icon burn-loot-hud";
  btn.dataset.tooltip = L("HudTip");
  btn.innerHTML = '<i class="fa-solid fa-sack"></i>';
  btn.classList.toggle("active", tabOfKey(lootFlag(td)?.key) === "has");
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    // Выделено несколько — открыть сразу на всех.
    const many = canvas.tokens.controlled.map((t) => t.document).filter(isLootable);
    openLootManager(many.length > 1 && many.includes(td) ? many : td);
  });
  (root.querySelector(".col.right") ?? root).appendChild(btn);
});

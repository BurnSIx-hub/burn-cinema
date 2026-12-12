/**
 * 🔥 Добыча — спор за вещь.
 *
 * Игрок щёлкает по ценной вещи — это «Хочу». Остальным героям сцены ГМ шлёт
 * вопрос «Хочу / Не надо». Все ответили или вышло время: один желающий
 * забирает, несколько — бросают к20, ничья перебрасывается. Спор живёт в
 * памяти клиента активного ГМа: ушёл ГМ — вещь просто осталась на теле.
 */

import { MODULE_ID, FLAG, normalizeRecord, isVisible, rarityOf } from "./logic.mjs";
import { CONTEST, isContested, winnerOf } from "./scatter-logic.mjs";
import { makeDraggable, moveTo, savedPos } from "./drag.mjs";
import { mutate } from "./store.mjs";
import { currentLook } from "./panel.mjs";

const SOCKET = `module.${MODULE_ID}`;
const L = (k) => game.i18n.localize(`BURNLOOT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNLOOT.${k}`, d);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

const contests = new Map(); // `${bodyUuid}|${itemId}` → спор
const emit = (msg, users) => users.length && game.socket.emit(SOCKET, msg, { recipients: users });

/** Герои сцены: активные игроки, чей персонаж стоит на сцене тела. → Map(userId → Actor) */
export function heroesOn(scene) {
  const out = new Map();
  for (const u of game.users) {
    if (!u.active || u.isGM || !u.character) continue;
    if (scene.tokens.some((t) => t.actor?.id === u.character.id)) out.set(u.id, u.character);
  }
  return out;
}

/** Групповая добыча выключена — никаких споров: кто взял, того и вещь. */
export const contestMode = () => {
  if (!game.settings.get(MODULE_ID, "lootGroup")) return CONTEST.NONE;
  const m = game.settings.get(MODULE_ID, "lootContest");
  return m === CONTEST.ALL ? m : CONTEST.VALUE;
};
export const contestOf = (bodyUuid, itemId) => contests.get(`${bodyUuid}|${itemId}`) ?? null;

export function needsContest(it, scene, userId) {
  const heroes = heroesOn(scene);
  const n = heroes.size + (heroes.has(userId) ? 0 : 1);
  return isContested(it, rarityOf(it.data), contestMode(), n);
}

/** Лица желающих — для окна игрока. */
export function claimFaces(bodyUuid, itemId) {
  const c = contestOf(bodyUuid, itemId);
  return c ? [...c.claims.values()].map((a) => a.img || "icons/svg/mystery-man.svg") : [];
}

/**
 * Заявка «Хочу». Новый спор спрашивает остальных.
 * deps: {shown(it), changed(td, rec), deliver(td, key, actor, res), report(td, actor, res)}
 */
export function claim(td, it, user, actor, deps) {
  const id = `${td.uuid}|${it.id}`;
  const old = contests.get(id);
  if (old) {
    // Вошёл в игру уже во время спора, его не спрашивали — заявка всё равно считается.
    if (!old.done && !old.waiting.has(user.id) && !old.claims.has(user.id) && !old.declined.has(user.id)) {
      old.claims.set(user.id, actor);
      return old.deps.changed(td);
    }
    return answer(id, user.id, true, actor);
  }
  const others = [...heroesOn(td.parent)].filter(([uid]) => uid !== user.id);
  const secs = Math.max(5, Number(game.settings.get(MODULE_ID, "lootContestTime")) || 20);
  const c = {
    id, td, itemId: it.id, deps, shown: deps.shown(it),
    claims: new Map([[user.id, actor]]),
    waiting: new Map(others),
    declined: new Set(),
    timer: null
  };
  contests.set(id, c);
  c.timer = setTimeout(() => finish(id), secs * 1000);
  emit({ type: "loot.ask", data: { id, sceneId: td.parent.id, name: td.name, item: c.shown, secs, who: actor.name } }, [...c.waiting.keys()]);
  if (!c.waiting.size) finish(id);
}

/** Ответ игрока; чужие и повторные ответы не считаются. */
export function answer(id, userId, want, actor = null) {
  const c = contests.get(id);
  if (!c || !c.waiting.has(userId)) return;
  const hero = actor ?? c.waiting.get(userId);
  c.waiting.delete(userId);
  if (want) c.claims.set(userId, hero); else c.declined.add(userId);
  emit({ type: "loot.askClose", id }, [userId]);
  c.deps.changed(c.td);
  if (!c.waiting.size) finish(id);
}

export function dropUser(userId) {
  for (const [id, c] of contests) if (c.waiting.delete(userId) && !c.waiting.size) finish(id);
}

/** Тело удалено: споры за него снимаются. */
export function dropBody(bodyUuid) {
  for (const [id, c] of contests) {
    if (c.td.uuid !== bodyUuid) continue;
    clearTimeout(c.timer);
    contests.delete(id);
    emit({ type: "loot.askClose", id }, [...c.waiting.keys()]);
  }
}

async function finish(id) {
  const c = contests.get(id);
  if (!c || c.done) return;
  c.done = true;
  clearTimeout(c.timer);
  emit({ type: "loot.askClose", id }, [...c.waiting.keys()]);
  c.waiting.clear();
  try {
    const key = c.td.flags?.[MODULE_ID]?.[FLAG]?.key;
    let ids = [...c.claims.keys()], winner = ids[0];
    const rounds = [], rolls = [];
    while (ids.length > 1 && rounds.length < 20) {
      const round = {};
      for (const uid of ids) {
        const roll = await new Roll("1d20").evaluate();
        rolls.push(roll);
        round[uid] = roll.total;
      }
      rounds.push(round);
      const r = winnerOf(round);
      winner = r.winner ?? r.tied[0];
      if (r.winner) break;
      ids = r.tied;
    }
    const actor = c.claims.get(winner);
    const res = await mutate(async (all) => {
      const rec = all[key] ? normalizeRecord(all[key]) : null;
      const it = rec?.items.find((x) => x.id === c.itemId && isVisible(rec, x));
      if (!it) return { rec, gone: true };
      it.taken = true;
      all[key] = rec;
      return { rec, items: [it], coins: 0, shares: {} };
    });
    // Отдаём после записи: сбой выдачи вернёт вещь на тело, а не раздвоит её.
    if (!res.gone) await c.deps.deliver(c.td, key, actor, res);
    contests.delete(id);
    if (res.gone) emit({ type: "loot.note", key: "Gone" }, [...c.claims.keys()]);
    else if (rounds.length) await card(c, rounds, rolls, actor);
    else await c.deps.report(c.td, actor, res);
    c.deps.changed(c.td, res.gone ? null : res.rec);
  } catch (e) {
    contests.delete(id);
    console.error(`${MODULE_ID} | добыча: спор`, e);
    ui.notifications.error(LF("GmError", { error: e.message }));
    emit({ type: "loot.note", key: "Error" }, [...c.claims.keys()]);
    c.deps.changed(c.td);
  }
}

async function card(c, rounds, rolls, actor) {
  const rows = [...c.claims].map(([uid, a]) => {
    const list = rounds.map((r) => r[uid]).filter((v) => v !== undefined).join(" → ");
    return `<li class="${a === actor ? "win" : ""}"><img src="${esc(a.img)}"><span>${esc(a.name)}</span><b>${list}</b></li>`;
  });
  await ChatMessage.create({
    speaker: { alias: c.td.name }, rolls, sound: CONFIG.sounds.dice,
    content: `<div class="burn-loot-chat contest"><div class="blc-item"><img src="${esc(c.shown.img)}"><span>${esc(c.shown.name)}</span></div>
      <ul>${rows.join("")}</ul><div class="blc-head">${esc(LF("ContestWon", { who: actor.name }))}</div></div>`
  });
}

/* ───────────────────────── Вопрос у игрока ────────────────────────────── */

const asks = new Map(); // id → {el, timer}

export function closeAsk(id) {
  const a = asks.get(id);
  if (!a) return;
  clearTimeout(a.timer);
  asks.delete(id);
  a.el.remove();
}

export function closeAllAsks() {
  for (const id of [...asks.keys()]) closeAsk(id);
}

/** Вопросы: где поставил игрок, иначе снизу посередине. */
function placeAsks(root) {
  const p = savedPos("asks");
  if (p) moveTo(root, p.x, p.y);
  else moveTo(root, (window.innerWidth - root.offsetWidth) / 2, window.innerHeight - root.offsetHeight - 120);
}

export function showAsk(d, reply) {
  closeAsk(d.id);
  let root = document.getElementById("burn-loot-asks");
  if (!root) {
    root = document.createElement("div");
    root.id = "burn-loot-asks";
    document.body.appendChild(root);
    root.addEventListener("pointerdown", (e) => e.stopPropagation());
    makeDraggable(root, "asks", () => placeAsks(root));
  }
  const it = d.item;
  const el = document.createElement("div");
  el.className = `burn-loot-ask look-${currentLook()} ${it.clue ? "clue" : `r-${esc(it.rarity || "common")}`}`;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", it.name);
  el.innerHTML = `<img src="${esc(it.img)}" alt="">
    <div class="bla-text"><div class="bla-who">${esc(LF("AskWho", { who: d.who }))}</div>
      <div class="blp-name">${esc(it.name)}</div><div class="blp-sub">${esc(it.sub)}</div></div>
    <div class="bla-btns"><button type="button" class="blp-btn go" data-want="1">${esc(L("Want"))}</button>
      <button type="button" class="blp-btn" data-want="">${esc(L("Pass"))}</button></div>
    <div class="bla-bar"><i style="animation-duration:${Number(d.secs)}s"></i></div>`;
  el.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-want]");
    if (!b) return;
    closeAsk(d.id);
    reply(!!b.dataset.want);
  });
  root.appendChild(el);
  placeAsks(root);
  asks.set(d.id, { el, timer: setTimeout(() => closeAsk(d.id), d.secs * 1000 + 1500) });
}

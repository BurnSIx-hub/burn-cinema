/** 🔥 Добыча — окно «Раскидать»: бюджет боя по мобам. */

import { MODULE_ID, FLAG, newKey, isKey, randomHex, normalizeRecord, normalizeItem, rarityOf } from "./logic.mjs";
import { planScatter, suggestBudget, worth, difficultyOf, typeOf, TYPES, HARVEST_IMG } from "./scatter-logic.mjs";
import { loadStore, getRecord, mutate, inTurn } from "./store.mjs";
import { drawAllBadges } from "./badge.mjs";
import { dragByBody } from "./drag.mjs";
import { isLootable, flagChanges, QUIET } from "./main.mjs";

const { ApplicationV2 } = foundry.applications.api;
const L = (k) => game.i18n.localize(`BURNLOOT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNLOOT.${k}`, d);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
const ID = "burn-loot-scatter";
const PHYSICAL = new Set(["weapon", "equipment", "consumable", "tool", "loot"]);
const TO_GP = { cp: 0.01, sp: 0.1, ep: 0.5, gp: 1, pp: 10 };

const keyOf = (td) => {
  const k = td.flags?.[MODULE_ID]?.[FLAG]?.key;
  return isKey(k) ? k : null;
};
const typeKey = (td) => {
  const v = td.actor?.system?.details?.type?.value;
  return TYPES[v] ? v : "humanoid";
};
const typeLabel = (k) => {
  const c = CONFIG.DND5E?.creatureTypes?.[k];
  return game.i18n.localize(c?.label ?? c ?? k);
};

/** Обыскано хоть раз — не трогаем: игроки уже видели. rec — запись из файла, иначе из памяти. */
function touched(td, rec = getRecord(keyOf(td))) {
  if (!rec) return false;
  return Object.keys(td.flags?.[MODULE_ID]?.[FLAG]?.tried ?? {}).length > 0
    || rec.coins.taken > 0 || rec.items.some((i) => i.taken) || rec.equip.rolled;
}

/** Мобы расклада: враги текущего боя сцены, выделенные токены или вся сцена. */
export function bodiesFor(scope, marked = null) {
  const scene = canvas.scene;
  if (scope === "marked") return (marked ?? []).filter((t) => t.parent === scene && scene.tokens.has(t.id));
  const all = (scene?.tokens.contents ?? []).filter(isLootable);
  const hostile = (t) => t.disposition !== CONST.TOKEN_DISPOSITIONS.FRIENDLY;
  if (scope === "selected") return canvas.tokens.controlled.map((t) => t.document).filter(isLootable);
  if (scope === "combat") {
    const ids = new Set(game.combats.filter((c) => c.combatants.some((x) => x.sceneId === scene?.id))
      .flatMap((c) => c.combatants.filter((x) => x.sceneId === scene.id).map((x) => x.tokenId)));
    return all.filter((t) => ids.has(t.id) && hostile(t));
  }
  return all.filter(hostile);
}

function party() {
  const p = game.actors.party?.system?.members?.map?.((m) => m.actor)?.filter((a) => a?.type === "character") ?? [];
  if (p.length) return p;
  return game.users.filter((u) => !u.isGM && u.character).map((u) => u.character);
}

/** Сложность боя по опыту мобов и уровням партии (таблица dnd5e). */
function fight(bodies) {
  const xp = bodies.reduce((s, t) => s + (Number(t.actor?.system?.details?.xp?.value) || 0), 0);
  const heroes = party();
  const table = CONFIG.DND5E?.ENCOUNTER_DIFFICULTY ?? [];
  const sum = [0, 0, 0];
  for (const a of heroes) (table[a.system?.details?.level ?? 1] ?? []).slice(0, 3).forEach((v, i) => { sum[i] += v; });
  return { xp, heroes: heroes.length, level: difficultyOf(xp, heroes.length ? sum : null) };
}

/* ─────────────────────────── Набор вещей ──────────────────────────────── */

const itemPacks = () => game.packs.filter((p) => p.documentName === "Item" && p.index.some((e) => PHYSICAL.has(e.type)));

/** По умолчанию — наборы снаряжения; служебные наборы модулей автоматизации не берём. */
function defaultPacks() {
  const good = itemPacks().filter((p) => /(^|\.)(items|equipment(24)?|goods|tradegoods|misc)$/i.test(p.collection)
    && !/^(chris-premades|gambits-premades|midi-qol|dnd5e-animations|paracuiz)/.test(p.collection));
  const own = good.filter((p) => !p.collection.startsWith("dnd5e."));
  // Одного тематического набора мало — тогда добавляем набор системы.
  const rich = own.reduce((s, p) => s + p.index.filter((e) => PHYSICAL.has(e.type)).length, 0) >= 100;
  return (rich ? own : good).map((p) => p.collection);
}

const NO_PACKS = "-";
function savedPacks() {
  const list = game.settings.get(MODULE_ID, "lootPacks");
  // Пустой список — «ничего не выбирал»; снятые все галочки хранятся как ["-"].
  if (!Array.isArray(list) || !list.length) return defaultPacks();
  const ok = list.filter((c) => game.packs.has(c));
  return ok.length || list[0] === NO_PACKS ? ok : defaultPacks();
}

const priceOf = (sys) => {
  const p = sys?.price ?? {};
  return (Number(p.value) || 0) * (TO_GP[p.denomination] ?? 1);
};

async function buildPool(packs) {
  const out = [], seen = new Set();
  for (const id of packs) {
    const pack = game.packs.get(id);
    if (!pack) continue;
    const index = await pack.getIndex({ fields: ["system.price", "system.rarities", "system.rarity", "system.type", "system.container", "system.quantity"] });
    for (const e of index) {
      if (!PHYSICAL.has(e.type) || e.system?.container) continue;
      const sub = e.system?.type?.value;
      if (sub === "natural" || sub === "vehicle" || sub === "siege") continue;
      const price = worth(priceOf(e.system), rarityOf(e), e.type);
      const name = e.name.trim().toLowerCase();
      if (price <= 0 || seen.has(name)) continue; // одна вещь из двух наборов не должна выпадать вдвое чаще
      seen.add(name);
      out.push({ uuid: e.uuid, name: e.name, type: e.type, price, rarity: rarityOf(e) });
    }
  }
  return out;
}

async function drawTable(uuid, n) {
  const table = game.tables.get(uuid);
  if (!table) return null;
  const out = [];
  for (let i = 0; i < n; i++) {
    const { results } = await table.roll();
    for (const r of results) {
      const doc = r.documentUuid ? await fromUuid(r.documentUuid) : null;
      if (doc?.documentName === "Item" && PHYSICAL.has(doc.type)) {
        out.push({ uuid: doc.uuid, name: doc.name, price: worth(priceOf(doc.system), rarityOf(doc.toObject()), doc.type), rarity: rarityOf(doc.toObject()) });
      }
    }
  }
  return out;
}

/* ─────────────────────────── Применить план ───────────────────────────── */

const HIDES = (k) => ({
  type: "loot", img: HARVEST_IMG[k.kind],
  name: LF("HarvestName", { part: L(`Part.${k.kind}`), name: k.owner }),
  system: { quantity: 1, price: { value: k.price, denomination: "gp" }, type: { value: "material" } }
});

async function itemData(uuid) {
  const doc = await fromUuid(uuid);
  if (!doc) return null;
  const d = game.items.fromCompendium(doc, { clearFolder: true, keepId: false });
  delete d._id;
  return d;
}

/** Надетое и прочее имущество самого моба (без когтей и пустых мешков). */
function ownGear(td) {
  return (td.actor?.items.contents ?? [])
    .filter((i) => PHYSICAL.has(i.type) && i.system.type?.value !== "natural" && i.system.quantity !== 0)
    .map((i) => {
      const d = i.toObject();
      delete d._id;
      return normalizeItem({ id: randomHex(6), data: d, qty: d.system?.quantity || 1, eq: !!d.system?.equipped, auto: true });
    });
}

export async function runScatter({ bodies, budget, packs, coins, items, gear, tables = {} }) {
  await loadStore({ force: true });
  const list = bodies.filter((t) => !touched(t));
  if (!list.length) return { done: 0, skipped: bodies.length, total: null };
  const pool = items ? await buildPool(packs) : [];
  const mobs = [];
  for (const t of list) {
    const type = typeKey(t);
    const tab = items && tables[type] ? await drawTable(tables[type], 1 + Math.floor(Math.random() * 2)) : null;
    mobs.push({ id: t.id, cr: Number(t.actor.system.details?.cr) || 0, type, fixed: tab });
  }
  const plan = planScatter(mobs, { budget, pool, coins, items });

  // Сначала достать все вещи, потом одна запись файла на весь бой.
  const ready = {};
  for (const t of list) {
    const p = plan[t.id], made = [];
    for (const k of p.harvest ?? []) {
      made.push(normalizeItem({ id: randomHex(6), data: HIDES({ ...k, owner: t.name }), qty: 1, check: true, dc: k.dc, auto: true }));
    }
    for (const e of p.items) {
      const d = await itemData(e.uuid);
      if (d) made.push(normalizeItem({ id: randomHex(6), data: d, qty: d.system?.quantity || 1, check: e.check, dc: e.dc, auto: true }));
    }
    if (gear && !p.harvest) made.push(...ownGear(t));
    ready[t.id] = made;
  }
  return inTurn(() => apply(list.filter((t) => t.parent?.tokens.has(t.id)), plan, ready, { coins, items, gear, skipped: bodies.length, total: pool.length }));
}

/** Записать расклад: одна запись файла и одно обновление токенов на весь бой. */
async function apply(list, plan, ready, { coins, items, gear, skipped, total }) {
  const keys = Object.fromEntries(list.map((t) => [t.id, keyOf(t) ?? newKey()]));
  // Пока тянулись наборы, игрок мог открыть тело: проверяем ещё раз — уже под очередью записи.
  const recs = await mutate((all) => {
    const out = {};
    for (const t of list) {
      const p = plan[t.id];
      const r = normalizeRecord(all[keys[t.id]] ?? {});
      if (all[keys[t.id]] && touched(t, r)) continue;
      const manual = r.items.filter((i) => !i.auto); // положенное ГМом руками остаётся
      const have = new Set(manual.map((i) => `${i.data.type}|${i.data.name}`));
      // Без вещей и снаряжения («только монеты») прежний расклад вещей не трогаем.
      const keep = items || gear ? [] : r.items.filter((i) => i.auto);
      r.items = [...manual, ...keep, ...ready[t.id].filter((i) => !have.has(`${i.data.type}|${i.data.name}`))];
      // Вписанное ГМом руками (500 зм боссу, свой навык и СЛ) расклад не трогает.
      if (coins && !(r.coins.hand && r.coins.max)) r.coins = { ...r.coins, den: "gp", now: p.coins.now, max: p.coins.max, found: p.coins.now, taken: 0 };
      // «Только монеты» поверх разложенных частей: разделка остаётся разделкой.
      if (items || gear || !keep.length) {
        r.harvest = !!p.harvest;
        if (!r.check.hand) r.check = { ...r.check, skill: p.skill, dc: p.dc };
      }
      out[t.id] = all[keys[t.id]] = normalizeRecord(r);
    }
    return out;
  }, Object.values(keys));
  const done = list.filter((t) => recs[t.id] && t.parent?.tokens.has(t.id));
  const upd = done.map((t) => ({ _id: t.id, ...flagChanges(t, keys[t.id], recs[t.id]) })).filter((u) => Object.keys(u).length > 1);
  if (upd.length) await done[0].parent.updateEmbeddedDocuments("Token", upd, { ...QUIET });
  drawAllBadges();
  return { done: done.length, skipped: skipped - done.length, total };
}

/* ───────────────────────────────── Окно ───────────────────────────────── */

class LootScatter extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: ID, classes: ["burn-loot-manager", "burn-loot-scatter"],
    window: { title: "BURNLOOT.ScatterBtn", icon: "fa-solid fa-dice", resizable: true },
    position: { width: 560, height: "auto" }
  };

  scope = null;
  budget = null; // null — подставить подсказку
  opt = { coins: true, items: true, gear: false };
  onDone = null;
  #hooks = [];
  #running = false;

  async _renderHTML() {
    await loadStore();
    this.scope ??= this.marked?.length ? "marked" : bodiesFor("combat").length ? "combat" : canvas.tokens?.controlled.some((t) => isLootable(t.document)) ? "selected" : "scene";
    const bodies = bodiesFor(this.scope, this.marked);
    const free = bodies.filter((t) => !touched(t));
    const f = fight(bodies);
    const hint = suggestBudget(free.map((t) => ({ cr: t.actor.system.details?.cr, type: typeKey(t) })), f.level);
    const budget = this.budget ?? hint;
    const types = [...new Set(free.map(typeKey))];
    const tabs = game.settings.get(MODULE_ID, "lootTables") ?? {};
    const packs = savedPacks();
    const opt = (v, cur, label) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(label)}</option>`;
    const box = (k, label) => `<label class="blm-box"><input type="checkbox" data-o="${k}" ${this.opt[k] ? "checked" : ""}><span>${esc(L(label))}</span></label>`;
    const tl = game.tables.contents.sort((a, b) => a.name.localeCompare(b.name));
    return `
      <div class="blm-row"><label>${esc(L("Scope"))}</label><select data-s="scope">${[...(this.marked?.length ? ["marked"] : []), "combat", "selected", "scene"].map((s) => opt(s, this.scope, `${L(`Scopes.${s}`)} (${bodiesFor(s, this.marked).length})`)).join("")}</select></div>
      <p class="bls-info">${esc(free.length ? LF("FightInfo", { n: free.length, diff: L(`Diff.${f.level}`), xp: f.xp, heroes: f.heroes }) : L("NobodyToLoot"))}${bodies.length > free.length ? ` ${esc(LF("SkipTouched", { n: bodies.length - free.length }))}` : ""}</p>
      <div class="blm-row bls-budget"><label>${esc(L("Budget"))} <input type="number" min="0" data-s="budget" value="${budget}"></label>
        <button type="button" class="blp-btn" data-tool="hint" data-tooltip="${esc(L("HintTip"))}">${esc(LF("HintBtn", { n: hint }))}</button></div>
      <div class="bls-checks">${box("coins", "OptCoins")}${box("items", "OptItems")}${box("gear", "OptGear")}</div>
      ${types.length ? `<h3>${esc(L("TypesHead"))}</h3><div class="bls-types">${types.map((t) => `<label><span>${esc(typeLabel(t))}</span>
        <select data-table="${t}">${opt("", tabs[t] ?? "", L(typeOf(t).harvest ? "AutoHarvest" : "AutoCarry"))}${tl.map((x) => opt(x.id, tabs[t] ?? "", x.name)).join("")}</select></label>`).join("")}</div>` : ""}
      <details class="bls-packs" ${this.packsOpen ? "open" : ""}><summary>${esc(LF("PacksHead", { n: packs.length }))}</summary>
        ${itemPacks().map((p) => `<label class="blm-box"><input type="checkbox" data-pack="${esc(p.collection)}" ${packs.includes(p.collection) ? "checked" : ""}><span>${esc(p.title)} <small>${esc(p.metadata.packageName)}</small></span></label>`).join("")}</details>
      <div class="blp-foot"><button type="button" class="blp-btn go" data-tool="run" ${free.length && !this.#running ? "" : "disabled"}>${esc(L("Run"))}</button></div>`;
  }

  _replaceHTML(html, content) {
    const top = content.scrollTop;
    const f = content.contains(document.activeElement) ? document.activeElement.dataset : {};
    content.innerHTML = html;
    content.scrollTop = top;
    if (f.s) content.querySelector(`[data-s="${f.s}"]`)?.focus();
  }

  _onFirstRender() {
    const el = this.element.querySelector(".window-content");
    dragByBody(this, el);
    el.addEventListener("change", (ev) => this.#change(ev.target).catch((e) => this.#fail(e)));
    el.addEventListener("toggle", (ev) => { if (ev.target.matches(".bls-packs")) this.packsOpen = ev.target.open; }, true);
    el.addEventListener("click", (ev) => {
      const t = ev.target.closest("[data-tool]");
      if (t?.dataset.tool === "hint") { this.budget = null; this.render(); }
      if (t?.dataset.tool === "run" && !this.#running) {
        this.#running = t.disabled = true;
        this.#run().catch((e) => this.#fail(e)).finally(() => { this.#running = false; if (this.rendered) this.render(); });
      }
    });
    const again = foundry.utils.debounce(() => this.rendered && this.render(), 120);
    for (const h of ["controlToken", "createToken", "deleteToken", "createCombatant", "deleteCombatant", "deleteCombat", "canvasReady"]) this.#hooks.push([h, Hooks.on(h, again)]);
  }

  _onClose() {
    for (const [h, id] of this.#hooks) Hooks.off(h, id);
    this.#hooks = [];
  }

  #fail(e) {
    console.error(`${MODULE_ID} | добыча: расклад`, e);
    ui.notifications.error(LF("GmError", { error: e.message }));
  }

  async #change(el) {
    const d = el.dataset;
    if (d.s === "scope") { this.scope = el.value; this.budget = null; }
    else if (d.s === "budget") { this.budget = Math.max(0, Math.round(Number(el.value) || 0)); return; }
    else if (d.o) { this.opt[d.o] = el.checked; return; }
    else if (d.table) {
      const t = { ...(game.settings.get(MODULE_ID, "lootTables") ?? {}) };
      if (el.value) t[d.table] = el.value; else delete t[d.table];
      await game.settings.set(MODULE_ID, "lootTables", t);
      return;
    } else if (d.pack) {
      const set = new Set(savedPacks());
      if (el.checked) set.add(d.pack); else set.delete(d.pack);
      await game.settings.set(MODULE_ID, "lootPacks", set.size ? [...set] : [NO_PACKS]);
    }
    this.render();
  }

  async #run() {
    const el = this.element.querySelector('[data-s="budget"]');
    const res = await runScatter({
      bodies: bodiesFor(this.scope, this.marked), budget: Math.max(0, Math.round(Number(el.value) || 0)),
      packs: savedPacks(), tables: game.settings.get(MODULE_ID, "lootTables") ?? {}, ...this.opt
    });
    ui.notifications.info(LF("Scattered", { n: res.done }));
    this.onDone?.();
    if (this.opt.items && res.total === 0) ui.notifications.warn(L("EmptyPool"));
  }
}

export function openScatter(onDone, marked = null) {
  if (!game.user.isGM) return;
  const app = foundry.applications.instances.get(ID) ?? new LootScatter();
  if (onDone) app.onDone = onDone;
  app.marked = marked;
  app.scope = null;
  app.budget = null;
  app.render({ force: true });
  return app;
}

/** 🔥 Добыча — окно ГМа: что лежит на телах сцены. */

import { MODULE_ID, FLAG, DENOMS, STORE_DIR, newKey, isKey, randomHex, normalizeRecord, normalizeItem, resetRecord, rarityOf, isActive } from "./logic.mjs";
import { loadStore, getRecord, mutate, inTurn, tabOfKey } from "./store.mjs";
import { drawBadge } from "./badge.mjs";
import { openScatter } from "./scatter.mjs";
import { CONTEST } from "./scatter-logic.mjs";
import { dragByBody } from "./drag.mjs";
import { faceOf } from "./panel.mjs";
import { isLootable, isDead, skillLabel, syncFlag, pushViews, den, QUIET } from "./main.mjs";

const { ApplicationV2 } = foundry.applications.api;
const L = (k) => game.i18n.localize(`BURNLOOT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNLOOT.${k}`, d);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
const ID = "burn-loot-manager";

const keyOf = (td) => {
  const k = td.flags?.[MODULE_ID]?.[FLAG]?.key;
  return isKey(k) ? k : null;
};
const isNatural = (i) => i.type === "weapon" && i.system.type?.value === "natural";
const isPhysical = (i) => i.system?.constructor?.metadata?.inventoryItem !== undefined || "quantity" in (i.system ?? {});
export const canUnident = (data) => {
  const M = CONFIG.Item.dataModels[data.type];
  return !!M?.schema?.has?.("identified");
};

const bodies = (tds) => (Array.isArray(tds) ? tds : [tds]);

/** Изменить записи тел одной записью файла: создать при нужде, обновить флаги. */
export const editBody = (tds, fn) => inTurn(async () => {
  const list = bodies(tds).filter((t) => t?.parent?.tokens.has(t.id)); // могли удалить, пока ждали очереди
  if (!list.length) return null;
  const keys = list.map((t) => keyOf(t) ?? newKey());
  const recs = await mutate((all) => list.map((t, i) => {
    const r = normalizeRecord(all[keys[i]] ?? {});
    return (all[keys[i]] = normalizeRecord(fn(r, t) ?? r));
  }), keys);
  for (const [i, t] of list.entries()) {
    await syncFlag(t, keys[i], recs[i]);
    pushViews(t, recs[i]); // у игрока окно этого тела может быть открыто
    if (t.object) drawBadge(t.object);
  }
  return recs[0];
});

/** Убрать добычу с мобов совсем: и запись, и флаг. Сам токен остаётся. */
export const clearBody = (tds) => inTurn(async () => {
  const list = bodies(tds).filter(keyOf);
  if (!list.length) return;
  const keys = list.map(keyOf);
  await mutate((all) => { for (const k of keys) delete all[k]; });
  const del = foundry.data.operators.ForcedDeletion.create();
  for (const t of list) {
    if (!t.parent?.tokens.has(t.id)) continue;
    pushViews(t, normalizeRecord({}));
    await t.update({ [`flags.${MODULE_ID}.${FLAG}`]: del }, { ...QUIET });
    if (t.object) drawBadge(t.object);
  }
});

const TABS = ["has", "none", "done"];
const tabOf = (td) => tabOfKey(keyOf(td));

/** Вещь Foundry → строка добычи со своим id. */
const entry = (i, worn) => {
  const d = i.toObject();
  delete d._id;
  return normalizeItem({ id: randomHex(6), data: d, qty: d.system?.quantity || 1, eq: worn && !!d.system?.equipped });
};

class LootManager extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: ID, classes: ["burn-loot-manager", "burn-loot-main"],
    window: { title: "BURNLOOT.HudTip", icon: "fa-solid fa-sack", resizable: true },
    position: { width: 1260, height: 700 }
  };

  selected = null;
  #hooks = [];
  #timer = null;

  tab = null;
  marked = new Set(); // отмеченные мобы: действия идут сразу на всех

  bodies() {
    const list = (canvas.scene?.tokens.contents ?? []).filter(isLootable);
    return list.sort((a, b) => (isDead(b) - isDead(a)) || a.name.localeCompare(b.name));
  }

  /** Открытый моб — тот, что нарисован: selected выставляет _renderHTML. */
  get td() {
    const t = canvas.scene?.tokens.get(this.selected);
    return t && isLootable(t) ? t : null;
  }

  /**
   * Кого правим: отмеченные, если их несколько, иначе открытый моб.
   * Один отмеченный становится открытым (см. _renderHTML): раньше открыт был A,
   * отмечен B — и «Добавить», «Сброс», «Очистить» уходили в B.
   */
  get targets() {
    const m = this.bodies().filter((t) => this.marked.has(t.id));
    if (m.length > 1) return m;
    return this.td ? [this.td] : [];
  }

  /** Показать моба или нескольких (из меню токена). */
  focusOn(tds) {
    const list = bodies(tds);
    this.marked = new Set(list.length > 1 ? list.map((t) => t.id) : []);
    this.selected = list[0]?.id ?? null;
    this.tab = list[0] ? tabOf(list[0]) : null;
  }

  async _renderHTML() {
    await loadStore();
    const list = this.bodies();
    if (!list.length) return `<p class="blm-empty">${esc(L("NoBodies"))}</p>`;
    // Отметки удалённых мобов и прошлой сцены не считаются.
    const ids = new Set(list.map((t) => t.id));
    for (const id of this.marked) if (!ids.has(id)) this.marked.delete(id);
    const by = Object.fromEntries(TABS.map((t) => [t, list.filter((b) => tabOf(b) === t)]));
    const only = this.marked.size === 1 ? list.find((t) => this.marked.has(t.id)) : null;
    if (only) this.selected = only.id;
    // Моб сменил вкладку (положили добычу, всё забрали) — окно идёт за ним.
    const sel = list.find((t) => t.id === this.selected);
    if (sel) this.tab = tabOf(sel);
    this.tab ??= TABS.find((t) => by[t].length);
    const td = sel ?? by[this.tab][0] ?? null;
    this.selected = td?.id ?? null;
    const many = this.targets.length > 1 ? this.targets : null;
    const browsers = game.users.filter((u) => !u.isGM && u.can("FILES_BROWSE")).map((u) => u.name);
    const warn = browsers.length ? `<p class="blm-warn" data-tooltip="${esc(LF("BrowseWarn", { users: browsers.join(", "), dir: STORE_DIR }))}">${esc(LF("BrowseWarn", { users: browsers.join(", "), dir: STORE_DIR }))}</p>` : "";
    const btn = (tool, label, cls = "") => `<button type="button" class="blp-btn ${cls}" data-tool="${tool}">${esc(L(label))}</button>`;
    const rows = by[this.tab];
    return `${warn}<div class="blm-cols">
      <div class="blm-left">
        <div class="blm-tabs" role="tablist">${TABS.map((t) => `<button type="button" role="tab" aria-selected="${t === this.tab}" class="${t === this.tab ? "on" : ""}" data-tab="${t}">${esc(L(`Tabs.${t}`))} <b>${by[t].length}</b></button>`).join("")}</div>
        <nav class="blm-list">${rows.length ? rows.map((t) => this.#bodyRow(t, !many && t === td)).join("") : `<p class="blm-hint">${esc(L(`TabEmpty.${this.tab}`))}</p>`}</nav>
        <div class="blm-mark">${btn("markAll", rows.length && rows.every((t) => this.marked.has(t.id)) ? "MarkNone" : "MarkAll")}${btn("markMap", "MarkMap")}</div>
        ${this.#group()}
        ${btn("scatter", "ScatterBtn", "go")}</div>
      <div class="blm-right">${many ? this.#bulk(many, btn) : td ? this.#single(td, btn) : `<p class="blm-empty">${esc(L("PickBody"))}</p>`}</div>
    </div>`;
  }

  #single(td, btn) {
    const rec = getRecord(keyOf(td)) ?? normalizeRecord({});
    return `<section class="blm-main" data-drop>
        <header><h2>${esc(td.name)}</h2><div class="blm-add">${btn("inv", "FromInventory")}${btn("browse", "FromBrowser")}</div></header>
        <div class="blm-items">${rec.items.map((it) => this.#itemRow(it, rec)).join("")}
          <div class="blm-drop">${esc(L("DropHere"))}</div></div>
      </section>
      <aside class="blm-side">${this.#side(rec)}</aside>`;
  }

  /** Групповая добыча: выключатель и за что спорят. Настройка мира, на все сцены. */
  #group() {
    const on = game.settings.get(MODULE_ID, "lootGroup"), mode = game.settings.get(MODULE_ID, "lootContest");
    return `<div class="blm-group"><label class="blm-box" data-tooltip="${esc(L("Settings.Group.Hint"))}"><input type="checkbox" data-group ${on ? "checked" : ""}><span>${esc(L("GroupBox"))}</span></label>
      ${on ? `<select data-group-mode aria-label="${esc(L("Settings.Contest.Name"))}">${[CONTEST.VALUE, CONTEST.ALL].map((m) => `<option value="${m}" ${m === mode ? "selected" : ""}>${esc(L(`Contest.${m}`))}</option>`).join("")}</select>` : ""}</div>`;
  }

  #bulk(list, btn) {
    return `<section class="blm-main blm-bulk" data-drop>
        <header><h2>${esc(LF("BulkHead", { n: list.length }))}</h2></header>
        <div class="blm-faces">${list.map((t) => `<figure><img src="${esc(faceOf(t))}" alt=""><figcaption>${esc(t.name)}</figcaption></figure>`).join("")}</div>
        <div class="blm-drop">${esc(L("DropBulk"))}</div>
        <div class="blm-bulkbtns">${btn("inv", "FromInventory")}${btn("browse", "FromBrowser")}${btn("scatter", "ScatterBulk")}${btn("reset", "Reset")}${btn("clear", "ClearBulk")}${btn("unmark", "MarkNone")}</div>
      </section>`;
  }

  #bodyRow(t, on) {
    const rec = getRecord(keyOf(t)), tab = tabOf(t);
    const n = rec?.items.filter((i) => isActive(rec, i) && !i.taken && !i.spoiled).length ?? 0;
    const info = [isDead(t) ? L("Dead") : L("Alive"), tab === "has" ? LF("BodyInfo", { coins: `${Math.max(0, rec.coins.max - rec.coins.taken)} ${den(rec.coins.den)}`, n }) : ""].filter(Boolean).join(", ");
    const ic = (act, icon, tip) => `<button type="button" class="blm-ic" data-body-act="${act}" data-tooltip="${esc(L(tip))}" aria-label="${esc(L(tip))}"><i class="fa-solid ${icon}"></i></button>`;
    return `<div class="blm-body ${on ? "on" : ""}" data-body="${t.id}">
      <input type="checkbox" data-mark ${this.marked.has(t.id) ? "checked" : ""} data-tooltip="${esc(L("MarkTip"))}" aria-label="${esc(L("MarkTip"))}">
      <button type="button" class="blm-open"><img src="${esc(faceOf(t))}" alt=""><span><b>${esc(t.name)}</b><small>${esc(info)}</small></span></button>
      <span class="blm-acts">${ic("pan", "fa-location-crosshairs", "PanTip")}${keyOf(t) ? ic("clear", "fa-xmark", "ClearTip") : ""}</span></div>`;
  }

  #itemRow(it, rec) {
    const d = it.data;
    const state = it.taken ? L("Taken") : it.spoiled ? L("Spoiled") : it.check && it.found ? L("Found") : "";
    const R = CONFIG.DND5E?.itemRarity ?? {};
    const key = rarityOf(d);
    const rar = key ? game.i18n.localize(R[key]?.label ?? R[key] ?? "") : "";
    const sub = [state, it.eq ? L("Worn") : "", it.broken ? L("Broken") : "", rar].filter(Boolean).join(", ");
    const tog = (f, icon, tip, on) => `<button type="button" class="blm-ic ${on ? "on" : ""}" data-toggle="${f}" aria-pressed="${on}" data-tooltip="${esc(L(tip))}" aria-label="${esc(L(tip))}"><i class="fa-solid ${icon}"></i></button>`;
    const off = it.taken || it.spoiled || (it.eq && !rec.equip.on);
    return `<div class="blm-item ${off ? "off" : ""}" data-item="${esc(it.id)}">
      <img src="${esc(d.img || "icons/svg/item-bag.svg")}" alt="">
      <div class="blm-name"><b class="${it.clue ? "clue" : `r-${esc(key || "common")}`}">${esc(d.name)}</b><small>${esc(sub)}</small></div>
      <div class="blm-ctl"><input type="number" data-f="qty" value="${it.qty}" min="1" data-tooltip="${esc(L("Qty"))}" aria-label="${esc(L("Qty"))}">
      ${tog("clue", "fa-scroll", "ClueTip", it.clue)}
      ${canUnident(d) ? tog("unident", "fa-circle-question", "UnidentTip", it.unident) : '<span class="blm-ic none"></span>'}
      <button type="button" class="blm-chip ${it.check ? "on" : ""}" data-toggle="check">${esc(it.check ? L("WithCheck") : L("AtOnce"))}</button>
      <input type="number" data-f="dc" value="${it.dc}" min="0" max="40" ${it.check ? "" : "disabled"} data-tooltip="${esc(L("DC"))}" aria-label="${esc(L("DC"))}">
      <button type="button" class="blm-ic" data-del data-tooltip="${esc(L("Remove"))}" aria-label="${esc(L("Remove"))}"><i class="fa-solid fa-trash"></i></button></div>
    </div>`;
  }

  #side(rec) {
    const num = (path, v, max = "") => `<input type="number" data-r="${path}" value="${v}" min="0" ${max ? `max="${max}"` : ""}>`;
    const box = (path, v, label) => `<label class="blm-box"><input type="checkbox" data-r="${path}" ${v ? "checked" : ""}><span>${esc(L(label))}</span></label>`;
    const opt = (v, cur, label) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(label)}</option>`;
    const skills = Object.keys(CONFIG.DND5E?.skills ?? { prc: 1 }).map((k) => [k, skillLabel(k)]).sort((a, b) => a[1].localeCompare(b[1]));
    const pct = rec.coins.max ? Math.round((rec.coins.now / rec.coins.max) * 100) : 0;
    return `<div class="blm-sec"><h3>${esc(L("Coins"))}</h3>
      <div class="blm-bar"><i style="width:${pct}%"></i></div>
      <div class="blm-row"><label>${esc(L("CoinsNow"))} ${num("coins.now", rec.coins.now)}</label>
        <label>${esc(L("CoinsMax"))} ${num("coins.max", rec.coins.max)}</label>
        <select data-r="coins.den" aria-label="${esc(L("Coins"))}">${DENOMS.map((d) => opt(d, rec.coins.den, den(d))).join("")}</select></div>
      ${rec.coins.taken ? `<small>${esc(LF("CoinsTaken", { n: rec.coins.taken }))}</small>` : ""}
      ${box("split", rec.split, "SplitBox")}</div>
      <div class="blm-sec"><h3>${esc(L("Search"))}</h3>
      ${box("harvest", rec.harvest, "HarvestBox")}
      ${box("check.on", rec.check.on, "CheckBox")}
      <div class="blm-row ${rec.check.on ? "" : "off"}"><select data-r="check.skill" aria-label="${esc(L("Search"))}">${skills.map(([k, l]) => opt(k, rec.check.skill, l)).join("")}</select>
        <label data-tooltip="${esc(L("CoinDcTip"))}">${esc(L("CoinDc"))} ${num("check.dc", rec.check.dc, 40)}</label></div></div>
      <div class="blm-sec"><h3>${esc(L("Equip"))}</h3>
      ${box("equip.on", rec.equip.on, "EquipBox")}
      <div class="blm-row ${rec.equip.on ? "" : "off"}"><label>${esc(L("BreakPct"))} ${num("equip.pct", rec.equip.pct, 100)} %</label></div></div>
      <button type="button" class="blp-btn blm-reset" data-tool="reset">${esc(L("Reset"))}</button>`;
  }

  _replaceHTML(html, content) {
    // Что прокручивается, зависит от размера окна — помним всё.
    const keep = [".blm-items", ".blm-list", ".blm-left", ".blm-right", ".blm-side", ".blm-cols"].map((s) => [s, content.querySelector(s)?.scrollTop ?? 0]);
    const f = content.contains(document.activeElement) ? document.activeElement : null;
    const path = f?.dataset.r ? `[data-r="${f.dataset.r}"]`
      : f?.dataset.f ? `[data-item="${f.closest("[data-item]")?.dataset.item}"] [data-f="${f.dataset.f}"]` : null;
    content.innerHTML = html;
    for (const [s, y] of keep) { const e = y && content.querySelector(s); if (e) e.scrollTop = y; }
    if (path) content.querySelector(path)?.focus();
  }

  _onFirstRender() {
    const el = this.element.querySelector(".window-content");
    dragByBody(this, el);
    el.addEventListener("click", (ev) => this.#click(ev).catch((e) => this.#fail(e)));
    el.addEventListener("change", (ev) => this.#change(ev).catch((e) => this.#fail(e)));
    el.addEventListener("dragover", (ev) => { if (ev.target.closest("[data-drop]")) ev.preventDefault(); });
    el.addEventListener("drop", (ev) => this.#drop(ev).catch((e) => this.#fail(e)));
    const on = (h, fn) => this.#hooks.push([h, Hooks.on(h, fn)]);
    const again = () => this.later();
    for (const h of ["createToken", "deleteToken", "canvasReady", "updateActor", "updateCombatant"]) on(h, again);
    // Ходьба токенов окна не касается.
    const MOVE = new Set(["_id", "x", "y", "elevation", "rotation", "level", "sort", "_movementHistory", "_regions"]);
    on("updateToken", (_td, ch) => { if (Object.keys(ch).some((k) => !MOVE.has(k))) this.later(); });
    const dead = (e) => { if (e.statuses?.has(CONFIG.specialStatusEffects?.DEFEATED)) this.later(); };
    for (const h of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) on(h, dead);
  }

  _onClose() {
    for (const [h, id] of this.#hooks) Hooks.off(h, id);
    this.#hooks = [];
    clearTimeout(this.#timer);
    this.preview?.close();
  }

  #fail(e) {
    console.error(`${MODULE_ID} | добыча: окно ГМа`, e);
    ui.notifications.error(LF("GmError", { error: e.message }));
    this.later();
  }

  later() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      if (!this.rendered) return;
      // Число ещё печатают — перерисовка стёрла бы его; дождёмся, пока поле оставят.
      const f = this.element.ownerDocument.activeElement;
      if (f?.matches?.("input[type=number]") && f.value !== f.defaultValue && this.element.contains(f)) {
        return f.addEventListener("blur", () => this.later(), { once: true });
      }
      this.render();
    }, 80);
  }

  /** Вещь записи под курсором события — поправить и перерисовать. */
  async #editItem(id, fn) {
    await editBody(this.td, (r) => { const it = r.items.find((x) => x.id === id); if (it) fn(it, r); });
    this.later();
  }

  async #click(ev) {
    const tabBtn = ev.target.closest("[data-tab]");
    if (tabBtn) {
      if (this.tab === tabBtn.dataset.tab) return;
      this.tab = tabBtn.dataset.tab;
      this.selected = null; // откроется первый моб этой вкладки
      if (this.marked.size === 1) this.marked.clear(); // иначе отмеченный вернул бы свою вкладку
      return this.render();
    }
    const row = ev.target.closest("[data-body]");
    if (row) return this.#bodyClick(ev, row.dataset.body);
    const tool = ev.target.closest("[data-tool]")?.dataset.tool;
    if (tool) return this.#tool(tool);
    const id = ev.target.closest(".blm-item")?.dataset.item;
    if (!id) return;
    const t = ev.target.closest("[data-toggle]")?.dataset.toggle;
    if (t) return this.#editItem(id, (it) => { it[t] = !it[t]; if (t === "check") it.found = false; });
    if (ev.target.closest("[data-del]")) return this.#editItem(id, (it, r) => { r.items = r.items.filter((x) => x !== it); });
    if (ev.target.closest(".blm-name, img")) {
      const it = getRecord(keyOf(this.td))?.items.find((x) => x.id === id);
      if (!it) return;
      const data = structuredClone(it.data);
      delete data._id;
      // Вещи нет ни в мире, ни у актёра: сохранять правки листу некуда — только смотреть.
      const sheet = new Item.implementation(data).sheet;
      Object.defineProperty(sheet, "isEditable", { value: false });
      this.preview?.close();
      this.preview = sheet;
      sheet.render({ force: true });
    }
  }

  async #bodyClick(ev, id) {
    if (ev.target.matches("[data-mark]")) return; // обработает change
    const td = canvas.scene?.tokens.get(id);
    if (!td) return;
    const act = ev.target.closest("[data-body-act]")?.dataset.bodyAct;
    if (act === "pan") {
      const c = td.object?.center;
      return c ? canvas.animatePan({ x: c.x, y: c.y, duration: 300 }) : undefined;
    }
    if (act === "clear") return this.#clear([td]);
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
      // Ctrl — по одному, Shift — подряд от открытого.
      const ids = this.bodies().filter((t) => tabOf(t) === this.tab).map((t) => t.id);
      if (this.selected && !this.marked.size) this.marked.add(this.selected);
      if (ev.shiftKey && this.selected) {
        const [a, b] = [ids.indexOf(this.selected), ids.indexOf(id)].sort((x, y) => x - y);
        if (a >= 0) for (const x of ids.slice(a, b + 1)) this.marked.add(x);
      } else if (!this.marked.delete(id)) this.marked.add(id);
    } else {
      this.marked.clear();
      this.selected = id;
    }
    this.render();
  }

  async #clear(list) {
    const full = list.filter((t) => tabOf(t) === "has");
    if (full.length) {
      const ok = await foundry.applications.api.DialogV2.confirm({
        window: { title: L("ClearTip") },
        content: `<p>${esc(LF("ClearAsk", { names: full.map((t) => t.name).join(", ") }))}</p>`
      });
      if (!ok) return;
    }
    await clearBody(list);
    for (const t of list) this.marked.delete(t.id);
    this.render();
  }

  async #change(ev) {
    const el = ev.target;
    if (el.matches("[data-mark]")) {
      const id = el.closest("[data-body]").dataset.body;
      if (el.checked) this.marked.add(id); else this.marked.delete(id);
      return this.render();
    }
    if (el.matches("[data-group]")) { await game.settings.set(MODULE_ID, "lootGroup", el.checked); return this.later(); }
    if (el.matches("[data-group-mode]")) return game.settings.set(MODULE_ID, "lootContest", el.value);
    const val = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value) : el.value;
    if (el.type === "number") el.defaultValue = el.value; // набрано и отправлено: перерисовку не держим
    const id = el.closest(".blm-item")?.dataset.item;
    if (id && el.dataset.f) return this.#editItem(id, (it) => { it[el.dataset.f] = val; });
    const path = el.dataset.r;
    if (!path) return;
    await editBody(this.td, (r) => {
      foundry.utils.setProperty(r, path, val);
      if (path.startsWith("coins.")) r.coins.hand = true;
      if (path === "check.skill" || path === "check.dc") r.check.hand = true;
      if (path === "coins.now") { r.coins.max = Math.max(r.coins.max, val); r.coins.found = val; }
      if (path === "coins.max") { r.coins.now = Math.min(r.coins.now, val); r.coins.found = Math.min(r.coins.found, val); }
      if (path === "equip.pct") r.equip.rolled = false;
      // Для разделки привычный навык — Природа; обратно — Внимание.
      if (path === "harvest") {
        if (val && r.check.skill === "prc") r.check.skill = "nat";
        if (!val && r.check.skill === "nat") r.check.skill = "prc";
      }
    });
    this.later();
  }

  async #drop(ev) {
    if (!ev.target.closest("[data-drop]")) return;
    ev.preventDefault();
    const TE = foundry.applications.ux.TextEditor.implementation;
    const data = TE.getDragEventData(ev);
    if (data?.type === "Folder") {
      const folder = await fromUuid(data.uuid);
      if (folder?.type === "Item") return this.add(folder.contents);
    }
    if (data?.type !== "Item") return;
    const item = await Item.implementation.fromDropData(data);
    if (item) return this.add([item]);
  }

  /** Добавить вещи в записи тел. Сундук кладём вместе с содержимым — отдельными строками. */
  async add(items, to = this.targets) {
    const ok = new Map();
    for (const i of items) {
      // Из папки компендия приходят строки оглавления, а не сами вещи.
      const full = i instanceof foundry.abstract.Document ? i : await fromUuid(i.uuid);
      if (!full || !isPhysical(full)) continue;
      ok.set(full.uuid, full);
      if (full.type === "container") for (const c of (await full.system.allContainedItems) ?? []) if (isPhysical(c)) ok.set(c.uuid, c);
    }
    if (!ok.size) return ui.notifications.warn(L("NotPhysical"));
    if (!to.length) return;
    await editBody(to, (r) => { for (const i of ok.values()) r.items.push(entry(i, false)); });
    this.render();
  }

  async #tool(tool) {
    const list = this.targets;
    if (tool === "scatter") return openScatter(() => this.later(), this.marked.size ? list : null);
    if (tool === "unmark") { this.marked.clear(); return this.render(); }
    if (tool === "markAll") {
      const rows = this.bodies().filter((t) => tabOf(t) === this.tab);
      const all = rows.every((t) => this.marked.has(t.id));
      for (const t of rows) if (all) this.marked.delete(t.id); else this.marked.add(t.id);
      return this.render();
    }
    if (tool === "markMap") {
      const sel = canvas.tokens.controlled.map((t) => t.document).filter(isLootable);
      if (!sel.length) return ui.notifications.info(L("MapEmpty"));
      this.focusOn(sel);
      return this.render();
    }
    if (!list.length) return;
    if (tool === "clear") return this.#clear(list);
    if (tool === "inv") {
      const gear = new Map(list.map((t) => [t.id, (t.actor?.items.contents ?? []).filter((i) => isPhysical(i) && !isNatural(i) && i.type !== "container" && i.system.quantity !== 0)]));
      if (![...gear.values()].some((g) => g.length)) return ui.notifications.info(L("EmptyInventory"));
      let added;
      const have = list.filter((t) => gear.get(t.id).length);
      await editBody(have, (r, t) => {
        if (t === have[0]) added = 0; // запись могла пойти на второй круг
        const old = new Set(r.items.map((x) => `${x.data.type}|${x.data.name}`));
        for (const i of gear.get(t.id)) if (!old.has(`${i.type}|${i.name}`)) { r.items.push(entry(i, true)); added++; }
      });
      if (!added) ui.notifications.info(L("AllAdded"));
      return this.render();
    }
    if (tool === "browse") {
      const CB = globalThis.dnd5e?.applications?.CompendiumBrowser;
      if (!CB) return ui.notifications.warn(L("NoBrowser"));
      const res = await CB.select({ filters: { locked: { documentClass: "Item", types: new Set(["weapon", "equipment", "consumable", "tool", "loot"]) } }, selection: { min: 1, max: 20 } });
      if (!res?.size) return;
      const docs = (await Promise.all([...res].map((u) => fromUuid(u)))).filter(Boolean);
      return this.add(docs, list); // пока выбирали, могли открыть другого моба
    }
    if (tool === "reset") {
      const keyed = list.filter(keyOf);
      if (!keyed.length) return;
      const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: L("Reset") }, content: `<p>${esc(LF("ResetAsk", { name: keyed.map((t) => t.name).join(", ") }))}</p>` });
      if (!ok) return;
      const del = foundry.data.operators.ForcedDeletion.create();
      for (const t of keyed) if (t.parent?.tokens.has(t.id)) await t.update({ [`flags.${MODULE_ID}.${FLAG}.tried`]: del }, { ...QUIET });
      await editBody(keyed, (r) => resetRecord(r));
      this.render();
    }
  }
}

export function openLootManager(token) {
  if (!game.user.isGM) return;
  const app = foundry.applications.instances.get(ID) ?? new LootManager();
  const list = (Array.isArray(token) ? token : [token]).map((t) => t?.document ?? t).filter((t) => t?.id);
  // Записи могли ещё не прочитаться: вкладку моба выбираем после загрузки.
  if (list.length) loadStore().then(() => { app.focusOn(list); if (app.rendered) app.render(); });
  app.render({ force: true });
  return app;
}

export function refreshManager() {
  foundry.applications.instances.get(ID)?.later();
}

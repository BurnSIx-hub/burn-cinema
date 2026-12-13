/**
 * 🔥 Осмотр предметов — окно ГМа: слева зоны сцены, в середине тексты и
 * проверки, справа плашка, какой её увидит игрок.
 *
 * Кнопки «Сохранить» нет: правка уходит сама, когда ГМ перестал печатать или
 * ушёл с поля. Публичная часть ложится в поведение региона, тексты — в файл
 * ГМа (store.mjs).
 */

import {
  MODULE_ID, BEHAVIOR_TYPE, FLAG_SEEN, VISIBILITY, REPEAT, CHECK, OUTCOME, TARGET, ACT, MAIN, STATES, STORE_DIR, DEFAULTS,
  normalizeSystem, newTextKey, isTextKey, newCheckId, statesOf, toModel, fromModel, composeView, isBlank
} from "./logic.mjs";
import { loadStore, getSecret, setSecrets, keyUses } from "./store.mjs";
import { wallsOf, nowOf, wallShapes, isSecretDoor } from "./targets.mjs";
import { plaqueHtml, viewData, checkLabel } from "./plaque.mjs";
import { startPick, stopPick } from "./pick.mjs";
import { MARK, MAKE, zonesOnScene, zoneFor, nameOf, behaviorData, cropMap } from "./zones.mjs";
import { askSure } from "../../scripts/ask-sure.mjs";

const { ApplicationV2, DialogV2 } = foundry.applications.api;
const L = (k) => game.i18n.localize(`BURNINSPECT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNINSPECT.${k}`, d);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
const ico = (n) => `<i class="fa-solid fa-${n}" inert></i>`;

const ICONS = { [TARGET.NONE]: "cube", [TARGET.WALL]: "block-brick", [TARGET.DOOR]: "door-closed", [TARGET.TOKEN]: "user" };
const TOOLS = { tile: "cube", point: "location-dot", wall: "block-brick", door: "door-closed", token: "user" };
/** Что показать справа: до проверок, все удались, все провалены. */
const MODES = ["first", OUTCOME.SUCCESS, OUTCOME.FAIL];
const SECONDS = [0, 5, 10, 20, 30, 60];

class InspectWindow extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "burn-inspect-manager",
    classes: ["burn-inspect-manager", "ntr-win"],
    window: {
      title: "BURNINSPECT.Title", icon: "fa-solid fa-magnifying-glass", resizable: true,
      controls: [
        { icon: "fa-solid fa-draw-polygon", label: "BURNINSPECT.ToRegions", action: "toRegions" },
        { icon: "fa-solid fa-rotate-left", label: "BURNINSPECT.ResetAll", action: "resetAll" }
      ]
    },
    actions: { toRegions: () => toRegions(), resetAll: () => resetAll() },
    position: { width: 1250, height: 800 }
  };

  #hooks = [];
  #saving = Promise.resolve();
  #drawing = 0;       // номер последнего предпросмотра: опоздавший не показывать
  behavior = null;
  model = null;       // правимая зона: публичное и тексты вместе
  tab = MAIN;
  mode = OUTCOME.SUCCESS;
  dirty = false;

  async _renderHTML() {
    await loadStore();
    const el = document.createElement("div");
    el.className = "ntr-app bim";
    const tools = Object.entries(TOOLS).map(([k, i]) => `<button type="button" data-do="add" data-kind="${k}">${ico(i)}${L(`Tool.${k}`)}</button>`);
    el.innerHTML = `
      <aside class="ntr-side"><div class="bim-add">${tools.join("")}</div><div class="ntr-list"></div></aside>
      <section class="ntr-edit"></section>
      <section class="ntr-view"></section>`;
    return el;
  }

  _replaceHTML(result, content) {
    if (!content.querySelector(".bim")) content.replaceChildren(result); // повторный render — только поднять окно
  }

  _onFirstRender() {
    const el = this.element;
    const fit = (v, room, min) => Math.max(min, Math.min(v, room - 20));
    this.setPosition({ width: fit(this.position.width, window.innerWidth, 620), height: fit(this.position.height, window.innerHeight, 400) });
    const at = (size, room) => Math.max(10, (room - size) / 2);
    this.setPosition({ left: at(this.position.width, window.innerWidth), top: at(this.position.height, window.innerHeight) });

    document.execCommand("defaultParagraphSeparator", false, "p");
    el.addEventListener("click", (e) => this.#click(e));
    for (const type of ["input", "change"]) el.addEventListener(type, (e) => this.#input(e));
    el.addEventListener("focusout", (e) => { if (e.target.closest?.("[data-f]")) this.#later(150); });
    el.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches(".ntr-row")) { e.preventDefault(); e.target.click(); }
    });
    // Из чужого окна или с сайта берём только слова: оформление ломало бы плашку
    el.addEventListener("paste", (e) => {
      if (!e.target.closest?.(".bim-text")) return;
      e.preventDefault();
      document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
    });
    el.addEventListener("drop", (e) => this.#drop(e));

    const refresh = foundry.utils.debounce(() => this.refresh(), 100);
    for (const h of ["createRegion", "updateRegion", "deleteRegion", "createRegionBehavior", "updateRegionBehavior",
      "deleteRegionBehavior", "updateWall", "deleteWall", "canvasReady"]) this.#hooks.push([h, Hooks.on(h, refresh)]);
    this.refresh();
  }

  _onClose() {
    for (const [h, id] of this.#hooks) Hooks.off(h, id);
    this.#hooks = [];
    stopPick();
    this.#save();
  }

  /* ───────────── Список и выбор ───────────── */

  /** Сцена или зоны изменились, в том числе у другого ГМа. Поле, в котором печатают, не трогаем. */
  refresh() {
    if (!this.element?.isConnected || !canvas?.ready) return;
    const zones = zonesOnScene();
    if (this.behavior && !zones.includes(this.behavior)) {
      this.#leave();
      this.#save(); // сцену сменили — зона жива, правку дописать; удалённой запись не коснётся
      this.behavior = this.model = null;
    }
    if (!this.behavior && zones.length) return this.select(zones[0]);
    if (!this.behavior) this.#drawEdit();
    else if (!this.dirty && !this.element.querySelector(".ntr-edit").contains(document.activeElement)) {
      const now = this.#read(this.behavior);
      if (JSON.stringify(now) !== JSON.stringify(this.model)) this.model = now;
      this.#drawEdit();
    }
    this.#drawList();
    this.#drawView();
  }

  /**
   * Уйти с поля до смены зоны или вкладки. Убранное со страницы поле браузер
   * досылает событием change, и правка попала бы уже в новую зону.
   */
  #leave() {
    const el = document.activeElement;
    if (this.element.querySelector(".ntr-edit")?.contains(el)) el.blur();
  }

  #read(behavior) {
    const sys = normalizeSystem(behavior.system);
    return toModel(sys, getSecret(sys.textKey));
  }

  select(behavior, { fresh = false } = {}) {
    this.#leave();
    this.#save();
    this.behavior = behavior;
    this.model = this.#read(behavior);
    const tabs = this.#tabs(), now = nowOf(behavior);
    this.tab = !fresh && tabs.includes(now) ? now : MAIN;
    // Для нынешнего вида текста нет — открываем тот, где он есть
    if (!fresh && !this.#filled(this.tab)) this.tab = tabs.find((t) => this.#filled(t)) ?? this.tab;
    this.#drawList();
    this.#drawEdit();
    this.#drawView();
    this.element.querySelector('.ntr-list [aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    if (fresh) this.element.querySelector('[data-f="title"]')?.select();
  }

  #filled(id) {
    const st = this.model.states[id];
    return !isBlank(st.text) || st.checks.length > 0;
  }

  #walls() {
    return this.model.target.walls.map((id) => canvas.scene.walls.get(id)).filter(Boolean);
  }

  /** Вкладки. «Когда найдена» — только у стены, где прячется или уже нашлась дверь. */
  #tabs() {
    const { kind } = this.model.target;
    if (kind !== TARGET.WALL || this.#filled("found") || this.#walls().some((w) => w.door !== CONST.WALL_DOOR_TYPES.NONE)) return STATES[kind];
    return [MAIN];
  }

  /** Вторая строка в списке: что в зоне настроено. */
  #about(b) {
    const sys = normalizeSystem(b.system), { kind } = sys.target;
    const states = statesOf(sys), sec = getSecret(sys.textKey);
    if ((kind === TARGET.DOOR || kind === TARGET.WALL) && !wallsOf(b).length) return L("WallGone");
    if (!sys.states.length && isBlank(sec.text)) return L("EmptyText");
    if (kind === TARGET.TOKEN) return states.map((x) => L(`State.token.${x.id}`)).join(", ").toLocaleLowerCase(game.i18n.lang);
    if (Object.values(sec.states ?? {}).some((x) => x.reveal) && wallsOf(b).some(isSecretDoor)) return L("SecretDoor");
    const checks = states.flatMap((x) => x.checks);
    if (!checks.length) return L("Plain");
    return checks.length === 1 ? checkLabel(checks[0]) : LF("Checks", { n: checks.length });
  }

  #drawList() {
    const box = this.element.querySelector(".ntr-list"), top = box.scrollTop;
    const rows = zonesOnScene().map((b) => {
      const { kind } = normalizeSystem(b.system).target;
      const seen = Object.keys(b.getFlag(MODULE_ID, FLAG_SEEN) ?? {}).length;
      const act = (what, icon, tip) => `<button type="button" data-do="${what}" data-tooltip="${esc(L(tip))}" aria-label="${esc(L(tip))}">${ico(icon)}</button>`;
      return `<div class="ntr-row ${b.disabled ? "bim-off" : ""}" tabindex="0" data-do="pick" data-id="${b.uuid}" aria-pressed="${b === this.behavior}">
        <div class="bim-thumb">${cropMap(b, 78, 50).html}<span class="bim-kind">${ico(ICONS[kind])}</span></div>
        <span><b>${esc(nameOf(b))}</b><small>${esc(`${L(`Kind.${kind || "thing"}`)} · ${this.#about(b)}`)}</small></span>
        ${seen ? `<em data-tooltip="${esc(L("SeenHint"))}">${ico("eye")}${seen}</em>` : ""}
        <div class="bim-acts">${act("pan", "location-crosshairs", "Pan")}${b.disabled ? act("toggle", "toggle-off", "Enable") : act("toggle", "toggle-on", "Disable")}${act("delete", "trash", "Delete")}</div></div>`;
    });
    // Кто из не-ГМов может смотреть файлы — тот найдёт и файл текстов.
    const browsers = game.users.filter((u) => !u.isGM && u.can("FILES_BROWSE")).map((u) => u.name);
    const warn = browsers.length
      ? `<p class="bim-warn">${ico("triangle-exclamation")} ${esc(LF("BrowseWarn", { users: browsers.join(", "), dir: STORE_DIR }))}</p>` : "";
    box.innerHTML = (rows.join("") || `<p class="ntr-empty">${L(canvas.scene ? "NoZones" : "NoScene")}</p>`) + warn;
    box.scrollTop = top;
  }

  /* ───────────── Поля ───────────── */

  #text(f, value, ph, cls = "") {
    const html = isBlank(value) ? "" : foundry.utils.cleanHTML?.(value) ?? value;
    const btn = (what, icon, tip) => `<button type="button" data-do="${what}" data-for="${f}" data-tooltip="${esc(L(tip))}" aria-label="${esc(L(tip))}">${ico(icon)}</button>`;
    return `<div class="bim-field ${cls}"><div class="bim-text" contenteditable="true" role="textbox" aria-multiline="true" data-f="${f}" data-ph="${esc(L(ph))}">${html}</div>
      <div class="bim-tools">${btn("picture", "image", "Picture")}${btn("rich", "pen-nib", "Rich")}</div></div>`;
  }

  #select(f, value, options) {
    const opts = options.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value) ? "selected" : ""}>${esc(t)}</option>`);
    return `<select data-f="${f}">${opts.join("")}</select>`;
  }

  #check(c) {
    const skills = Object.entries(CONFIG.DND5E?.skills ?? {}).map(([k, v]) => [k, game.i18n.localize(v.label)]);
    if (!skills.some(([k]) => k === c.skill)) skills.push([c.skill, c.skill]);
    skills.sort((a, b) => a[1].localeCompare(b[1], game.i18n.lang));
    const f = (k) => `c.${c.id}.${k}`;
    return `<div class="bim-check"><div class="bim-checkhead">
        ${c.act === ACT.LISTEN ? `<b>${ico("ear-listen")}${L("Listen")}</b>` : ""}
        ${this.#select(f("skill"), c.skill, skills)}
        ${this.#select(f("mode"), c.mode, [[CHECK.ROLL, L("ModeRoll")], [CHECK.PASSIVE, L("ModePassive")]])}
        <label>${L("DC")}<input type="number" data-f="${f("dc")}" value="${c.dc}" min="0" max="40"></label>
        <button type="button" class="ntr-x" data-do="dropCheck" data-id="${c.id}" data-tooltip="${esc(L("DropCheck"))}" aria-label="${esc(L("DropCheck"))}">${ico("xmark")}</button></div>
      <div class="bim-results"><span>${L("OnSuccess")}</span>${this.#text(f("ok"), c.ok, "DefaultFail", "small")}
        <span>${L("OnFail")}</span>${this.#text(f("fail"), c.fail, c.mode === CHECK.PASSIVE ? "SilentFail" : "DefaultFail", "small")}</div></div>`;
  }

  /** Подсказка в пустом «Видно сразу». */
  #introHint(kind) {
    if (kind === TARGET.TOKEN) return this.tab === MAIN ? "EmptyDead" : "EmptyAlive";
    if (this.tab === MAIN) return "EmptyMain";
    return kind === TARGET.WALL ? "EmptyFound" : "EmptyDoor";
  }

  #drawEdit() {
    const box = this.element.querySelector(".ntr-edit");
    const m = this.model;
    if (!m) {
      box.innerHTML = `<div class="ntr-fields"><p class="ntr-empty">${L("ChooseTool")}</p></div>`;
      return;
    }
    const top = box.querySelector(".ntr-fields")?.scrollTop ?? 0;
    const { kind } = m.target, st = m.states[this.tab], tabs = this.#tabs();
    const walls = this.#walls();
    const names = { [TARGET.TOKEN]: "token", [TARGET.DOOR]: "door" }[kind] ?? "wall";
    const listen = (kind === TARGET.DOOR && this.tab !== "open") || (kind === TARGET.WALL && this.tab === "found");
    const btn = (what, icon, text, tip = "") => `<button type="button" class="ntr-btn" data-do="${what}" ${tip ? `data-tooltip="${esc(L(tip))}"` : ""}>${ico(icon)}${L(text)}</button>`;
    const seconds = [...new Set([...SECONDS, m.duration])].sort((a, b) => a - b);

    const tabRow = tabs.length < 2 ? "" : `<div class="ntr-tabs">${tabs.map((t) =>
      `<button type="button" data-do="tab" data-id="${t}" aria-pressed="${t === this.tab}" class="${this.#filled(t) ? "" : "bim-none"}">${L(`State.${names}.${t}`)}</button>`).join("")}</div>`;
    let reveal = "";
    if (kind === TARGET.WALL && this.tab === MAIN && st.checks.length) {
      reveal = walls.some(isSecretDoor)
        ? `<label class="bim-switch"><input type="checkbox" data-f="reveal" ${st.reveal ? "checked" : ""}><span>${L("Reveal")}<small>${L("RevealHint")}</small></span></label>`
        : `<p class="bim-hint">${L("NoSecretDoor")}</p>`;
    }

    box.innerHTML = `<div class="ntr-fields">
      <div class="bim-top"><label class="ntr-f"><span>${L("Behavior.FIELDS.title.label")}</span><input type="text" data-f="title" value="${esc(m.title)}" placeholder="${esc(L("NoTitle"))}"></label>
        ${walls.length ? btn("segment", "plus", "Segment", "SegmentHint") : ""}</div>
      ${tabRow}
      <div class="ntr-f"><span>${L("Intro")}</span>${this.#text("text", st.text, this.#introHint(kind))}</div>
      <div class="bim-sect"><span>${L("ChecksHead")}</span>${listen && !st.checks.some((c) => c.act === ACT.LISTEN) ? btn("addListen", "ear-listen", "Listen") : ""}${btn("addCheck", "plus", "AddCheck")}</div>
      ${st.checks.map((c) => this.#check(c)).join("")}
      ${reveal}
      <div class="bim-glint"><label class="bim-switch"><input type="checkbox" data-f="glint.on" ${m.glint.on ? "checked" : ""}><span>${L("Glint")}<small>${L("GlintHint")}</small></span></label>
        ${m.glint.on ? `<div><label>${L("GlintFrom")}<input type="number" data-f="glint.dc" value="${m.glint.dc}" min="0" max="40"></label>
          <label>${L("GlintNear")}<input type="number" data-f="glint.range" value="${m.glint.range}" min="0" step="any">${esc(canvas.scene.grid.units || "")}</label></div>` : ""}</div>
      <div class="bim-note"><span>${ico("user-secret")} ${L("Note")}</span>${this.#text("gmNote", m.gmNote, "NoteHint", "small")}</div>
      <div class="bim-more">
        <label>${L("Sees")}${this.#select("visibility", m.visibility, Object.values(VISIBILITY).map((v) => [v, L(`SeesWho.${v}`)]))}</label>
        <label data-tooltip="${esc(L("Behavior.FIELDS.range.hint"))}">${L("Behavior.FIELDS.range.label")}<input type="number" data-f="range" value="${m.range}" min="0" step="any">${esc(canvas.scene.grid.units || "")}</label>
        <label>${L("Again")}${this.#select("repeat", m.repeat, Object.values(REPEAT).map((v) => [v, L(`AgainHow.${v}`)]))}</label>
        <label>${L("Stays")}${this.#select("duration", m.duration, seconds.map((v) => [v, v ? LF("Seconds", { n: v }) : L("UntilClosed")]))}</label>
        <span><button type="button" class="ntr-btn" data-do="sound" aria-pressed="${!!m.sound}" data-tooltip="${esc(m.sound || L("Behavior.FIELDS.sound.hint"))}">${ico("volume-high")}${L("Behavior.FIELDS.sound.label")}</button>
          ${m.sound ? `<button type="button" class="ntr-x" data-do="noSound" data-tooltip="${esc(L("NoSound"))}" aria-label="${esc(L("NoSound"))}">${ico("xmark")}</button>` : ""}</span>
      </div></div>`;
    box.querySelector(".ntr-fields").scrollTop = top;
  }

  /* ───────────── Предпросмотр ───────────── */

  /** Вид нынешней вкладки; null — в этом состоянии осматривать нечего. */
  #view() {
    const { states, target } = this.model;
    const filled = this.#filled(this.tab);
    if (target.kind === TARGET.TOKEN && !filled) return null;
    // Пустая вкладка двери и стены показывает главный текст, как и увидит игрок
    const st = filled ? states[this.tab] : states[MAIN];
    const checks = this.tab === "open" ? st.checks.filter((c) => c.act !== ACT.LISTEN) : st.checks;
    const texts = { text: st.text, checks: Object.fromEntries(checks.map((c) => [c.id, c])) };
    const outcomes = this.mode === "first" ? {} : Object.fromEntries(checks.map((c) => [c.id, this.mode]));
    const view = composeView({ id: this.tab, intro: !isBlank(st.text), checks }, texts, outcomes);
    return { checks, view, stateId: filled ? this.tab : MAIN, data: viewData(view) };
  }

  async #drawView() {
    const box = this.element.querySelector(".ntr-view");
    const turn = ++this.#drawing;
    if (!this.model) return void (box.innerHTML = "");
    const v = this.#view();
    const plaque = v ? await plaqueHtml({ title: this.model.title, ...v.data }) : "";
    if (turn !== this.#drawing || !this.model || !this.element?.isConnected) return;
    const map = cropMap(this.behavior, 402, 900, { cy: 100, room: 230, cells: 4 });
    const modes = !v?.checks.length ? "" : `<div class="ntr-seg">${MODES.map((m) => `<button type="button" data-do="mode" data-id="${m}" aria-pressed="${m === this.mode}">${L(`Mode.${m}`)}</button>`).join("")}</div>`;
    const shown = v
      ? `<div class="burn-inspect-plaque open below ${v.data.outcome === OUTCOME.FAIL ? "fail" : ""}" style="margin-top:${Math.round(Math.min(map.bottom, 250)) + 18}px" inert>${plaque}</div>`
      : `<p>${L(this.tab === MAIN ? "NotDead" : "NotAlive")}</p>`;
    box.innerHTML = `<div class="ntr-head"><span>${L("Preview")}</span>${modes}</div>
      <div class="bim-stage">${map.html}${shown}</div>
      <div class="bim-foot"><button type="button" class="ntr-btn ntr-send" data-do="showAll" ${v ? "" : "disabled"}>${ico("users")} ${L("ShowAll")}</button>
        <button type="button" class="ntr-btn" data-do="forget" data-tooltip="${esc(L("ForgetHint"))}">${ico("rotate-left")} ${L("Forget")}</button></div>`;
  }

  #viewLater = foundry.utils.debounce(() => this.element?.isConnected && this.#drawView(), 200);

  /* ───────────── Правка ───────────── */

  /** Где в модели лежит поле: объект и имя. */
  #slot(f, model = this.model, tab = this.tab) {
    const st = model.states[tab];
    const [, id, key] = /^c\.(\w+)\.(\w+)$/.exec(f) ?? [];
    if (id) return [st.checks.find((c) => c.id === id), key];
    if (f.startsWith("glint.")) return [model.glint, f.slice(6)];
    return f === "text" || f === "reveal" ? [st, f] : [model, f];
  }

  /**
   * Правка из отдельного окна: выбора файла или редактора. Пока оно открыто, ГМ мог
   * уйти на другую зону или вкладку, а правка должна лечь туда, откуда её начали.
   * @returns {(change: (old: string) => string) => void}
   */
  #putLater(f) {
    const b = this.behavior, tab = this.tab;
    return (change) => {
      const put = (model) => {
        const [to, key] = this.#slot(f, model, tab);
        if (to) to[key] = change(to[key]);
        return !!to;
      };
      if (this.behavior === b) {
        if (!put(this.model)) return;
        this.#touch();
        if (this.element?.isConnected) this.#drawEdit();
      } else {
        this.#queue(() => {
          const model = this.#read(b);
          return put(model) && this.#write(b, model);
        });
      }
    };
  }

  #input(ev) {
    const el = ev.target.closest?.("[data-f]");
    if (!el || !this.model) return;
    const [to, key] = this.#slot(el.dataset.f);
    if (!to) return;
    let v;
    if (el.isContentEditable) {
      v = isBlank(el.innerHTML) ? "" : el.innerHTML;
      // Стёртое поле держит пустой абзац, и подсказка в нём не показалась бы
      if (!v && el.innerHTML) el.replaceChildren();
    } else if (el.type === "checkbox") v = el.checked;
    else if (el.type === "number") {
      if (el.value === "" || !Number.isFinite(Number(el.value))) return;
      v = Math.max(0, Number(el.value));
      if (key === "dc") v = Math.min(40, Math.round(v));
    } else v = key === "duration" ? Number(el.value) : el.value;
    if (to[key] === v) return;
    to[key] = v;
    this.#touch(el.isContentEditable || el.type === "text" ? 1200 : 300);
    // Сменилась подсказка в поле провала или открылись числа блика
    if (key === "mode" || key === "on") this.#drawEdit();
  }

  #touch(ms = 0) {
    this.dirty = true;
    this.#later(ms);
    this.#viewLater();
  }

  #later(ms) {
    if (!this.dirty) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#save(), ms);
  }

  /** Записать правку. Зона и модель берутся сейчас: пока идёт запись, могут выбрать другую. */
  #save() {
    clearTimeout(this.timer);
    if (!this.dirty || !this.behavior) return this.#saving;
    this.dirty = false;
    const b = this.behavior, model = foundry.utils.deepClone(this.model);
    return this.#queue(() => this.#write(b, model), () => { if (this.behavior === b) this.dirty = true; });
  }

  #queue(job, onFail) {
    this.#saving = this.#saving.then(job).catch((e) => {
      console.error(`${MODULE_ID} | осмотр: правка не записана`, e);
      ui.notifications.error(L("StoreError"));
      onFail?.();
    });
    return this.#saving;
  }

  async #write(b, model) {
    const region = b.parent, scene = region?.parent;
    if (!scene?.regions.has(region.id) || !region.behaviors.has(b.id)) return; // зону успели удалить
    let key = normalizeSystem(b.system).textKey;
    // Скопированная зона делит ключ с оригиналом: со своими текстами ей нужен свой
    if (!isTextKey(key) || keyUses(key) > 1) key = newTextKey();
    const { system, secret } = fromModel(model, key);
    // Сначала тексты: если запись файла упадёт, зона не останется с ключом без текстов.
    await setSecrets({ [key]: secret });
    await b.update({ system });
    const name = `${MARK}${system.title}`;
    if (system.title && region.name.startsWith(MARK) && region.name !== name) await region.update({ name });
    // Правка одного текста поведения не меняет, и хук о ней не скажет
    if (this.element?.isConnected) this.#drawList();
  }

  /** Журнал или персонаж, брошенный в поле, становится ссылкой. */
  #drop(ev) {
    const el = ev.target.closest?.(".bim-text");
    if (!el) return;
    const TE = foundry.applications.ux.TextEditor.implementation;
    const data = TE.getDragEventData(ev);
    if (!data?.uuid) return;
    ev.preventDefault();
    Promise.resolve(TE.getContentLink(data)).then((link) => {
      if (!link) return;
      el.focus();
      document.execCommand("insertText", false, link);
    });
  }

  /** Картинка в конец текста: письмо, знак, рисунок на стене. */
  #picture(f) {
    const put = this.#putLater(f);
    new foundry.applications.apps.FilePicker.implementation({
      type: "image",
      callback: (path) => put((old) => `${isBlank(old) ? "" : old}<p><img src="${esc(path)}" alt=""></p>`)
    }).render({ force: true });
  }

  /** Полный редактор ядра — для картинок, ссылок и оформления. */
  async #rich(f) {
    const [to, key] = this.#slot(f), put = this.#putLater(f);
    if (!to) return;
    const was = to[key];
    // Строкой, а не элементом: из элемента диалог берёт одну разметку, и редактор открылся бы пустым
    const content = `<prose-mirror class="bim-rich" name="html" value="${esc(was)}"></prose-mirror>`;
    const html = await DialogV2.prompt({
      window: { title: L("Rich"), icon: "fa-solid fa-pen-nib" }, position: { width: 640 }, rejectClose: false,
      content, ok: { label: L("Done"), callback: (_ev, button) => button.form.elements.html.value }
    });
    if (typeof html === "string" && html !== was) put(() => (isBlank(html) ? "" : html));
  }

  /* ───────────── Кнопки ───────────── */

  async #click(ev) {
    const el = ev.target.closest?.("[data-do]");
    if (!el || el.disabled) return;
    if (el.dataset.do === "add") return this.#add(el.dataset.kind);
    const row = el.closest(".ntr-row");
    const b = row ? fromUuidSync(row.dataset.id) : this.behavior;
    if (!b) return;
    const st = this.model?.states[this.tab];
    switch (el.dataset.do) {
      case "pick": if (b !== this.behavior) this.select(b); return;
      case "pan": { const r = b.parent.bounds; return void canvas.animatePan({ x: r.x + r.width / 2, y: r.y + r.height / 2, duration: 400 }); }
      case "toggle": return void await b.update({ disabled: !b.disabled });
      case "delete": return this.#delete(b);
      case "tab": this.#leave(); this.tab = el.dataset.id; this.#drawEdit(); return this.#drawView();
      case "mode": this.mode = el.dataset.id; return this.#drawView();
      case "addCheck": return this.#addCheck(ACT.LOOK, st.checks.some((c) => c.skill === "inv") ? "prc" : "inv");
      case "addListen": return this.#addCheck(ACT.LISTEN, "prc");
      case "dropCheck": st.checks = st.checks.filter((c) => c.id !== el.dataset.id); this.#touch(); return this.#drawEdit();
      case "rich": return this.#rich(el.dataset.for);
      case "picture": return this.#picture(el.dataset.for);
      case "segment": return this.#segment();
      case "sound": return this.#sound();
      case "noSound": this.model.sound = ""; this.#touch(); return this.#drawEdit();
      case "showAll": { const v = this.#view(); await this.#save(); if (v) game.burnCinema.inspect.sendToAll(b, v.stateId, v.view); return; }
      case "forget": await game.burnCinema.inspect.resetInspectMemory(b); ui.notifications.info(LF("Forgotten", { title: nameOf(b) }));
    }
  }

  #addCheck(act, skill) {
    this.model.states[this.tab].checks.push({ id: newCheckId(), act, skill, mode: CHECK.ROLL, dc: DEFAULTS.dc, ok: "", fail: "" });
    this.#touch();
    this.#drawEdit();
    [...this.element.querySelectorAll(".bim-check select")].at(-2)?.focus();
  }

  #sound() {
    const put = this.#putLater("sound");
    new foundry.applications.apps.FilePicker.implementation({
      type: "audio", current: this.model.sound, callback: (path) => put(() => path)
    }).render({ force: true });
  }

  /** Окно на время выбора прячется: оно закрывает половину карты. */
  #pick(kind, onPick) {
    canvas.tokens.activate();
    this.element.classList.add("bim-away");
    startPick(kind, {
      onEnd: () => this.element?.classList.remove("bim-away"),
      onPick: (x) => onPick(x).catch((e) => {
        console.error(`${MODULE_ID} | осмотр: новая зона`, e);
        ui.notifications.error(L("Error"));
      })
    });
  }

  #add(kind) {
    if (!canvas.scene) return;
    this.#pick(kind, async (x) => {
      const old = zoneFor(kind, x);
      if (old) return this.select(old);
      const b = await MAKE[kind](x);
      if (b && this.element?.isConnected) this.select(b, { fresh: true });
    });
  }

  /** Длинная стена и двойная дверь — несколько отрезков одной зоной. Повторный щелчок отрезок убирает. */
  #segment() {
    const b = this.behavior, model = this.model;
    this.#pick("wall", async (w) => {
      if (this.model !== model) return;
      const ids = this.#walls().map((x) => x.id);
      const next = ids.includes(w.id) ? ids.filter((id) => id !== w.id) : [...ids, w.id];
      if (!next.length) return;
      model.target = { ...model.target, walls: next };
      this.#touch();
      await this.#save();
      await b.parent.update({ shapes: wallShapes(next.map((id) => canvas.scene.walls.get(id)), canvas.scene) });
      this.#drawEdit();
    });
  }

  async #delete(b) {
    const only = b.parent.behaviors.size === 1;
    const ok = await askSure({
      title: L("Delete"),
      content: only ? LF("DeleteZoneConfirm", { name: esc(nameOf(b)) }) : L("DeleteBehaviorConfirm")
    });
    if (ok) await (only ? b.parent : b).delete();
  }
}

/* ───────────────────────────── Меню окна ────────────────────────────────── */

async function toRegions() {
  const list = (canvas.regions?.controlled ?? []).filter((r) => !r.document.behaviors.some((b) => b.type === BEHAVIOR_TYPE));
  if (!list.length) return ui.notifications.warn(L("ToRegionsHint"));
  let last = null;
  for (const r of list) [last] = await r.document.createEmbeddedDocuments("RegionBehavior", [behaviorData()]);
  if (last) await openInspectEditor(last);
}

async function resetAll() {
  const ok = await askSure({ title: L("ResetAll"), action: L("Forget"), icon: "fa-solid fa-rotate-left", content: L("ResetAllConfirm") });
  if (ok) await game.burnCinema.inspect.resetInspectMemory();
}

export async function openInspectManager() {
  if (!game.user.isGM) return null;
  const app = foundry.applications.instances.get("burn-inspect-manager") ?? new InspectWindow();
  await app.render({ force: true });
  if (app.minimized) await app.maximize();
  return app;
}

/** Открыть окно сразу на этой зоне. */
export async function openInspectEditor(behavior) {
  if (!game.user.isGM || behavior?.type !== BEHAVIOR_TYPE) return;
  const app = await openInspectManager();
  if (behavior.parent?.parent === canvas?.scene && behavior !== app.behavior) app.select(behavior);
}

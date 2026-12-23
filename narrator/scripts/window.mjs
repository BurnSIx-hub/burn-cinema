/** Нарратор: окно ГМа. Текст, экран с предпросмотром и, по желанию, боковая панель со сценарием и историей. */

import { ALIGN, ANIM_IN, ANIM_OUT, EFFECTS, FITS, FONTS, FREE, LOOKS, SIGNS, batchPlan, hasContent, isVideo, migrateHistory, moveCue, normalizeCue, pickCue, tillEnd } from "./logic.mjs";
import { buildItem, buildMedia, fitItem } from "./screen.mjs";
import { actorArt, figure } from "./art.mjs";
import { dressFx, startFx } from "./fx.mjs";
import { signIcon, skyColors } from "./sky.mjs";
import * as store from "./store.mjs";
import { clearScreens, liveTo, preloadFor, readiness, sendCue, sendScriptBatch, sendScriptCue } from "./live.mjs";
import { askSure } from "../../scripts/ask-sure.mjs";

const L = (k) => game.i18n.localize(`NARRATOR.${k}`);
const LF = (k, d) => game.i18n.format(`NARRATOR.${k}`, d);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const opts = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("");
const ico = (n) => `<i class="fa-solid fa-${n}" inert></i>`;
const brief = (t, n = 5) => {
  const w = t.trim().split(/\s+/);
  return w.length > n + 1 ? `${w.slice(0, n).join(" ").replace(/[.,;:]$/, "")}…` : t;
};
const fileName = (src) => decodeURIComponent(String(src).split(/[\\/]/).pop().split("?")[0]);
const clock = (sec) => { const s = Math.round(sec); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const W_MAIN = 1130, W_SIDE = 290, HEIGHT = 715, W_MIN = 700, H_MIN = 400, MAX_HISTORY = 50;

export class NarratorApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "narrator-text-app",
    classes: ["ntr-win"],
    window: { title: "NARRATOR.Title", icon: "fa-solid fa-scroll", resizable: true },
    position: { width: W_MAIN, height: HEIGHT },
  };

  constructor(options = {}) {
    super(options);
    const memo = store.readMemo();
    this.side = memo.side === true;
    this.sideWidth = 0;                    // сколько ширины окна сейчас занимает панель сценария
    this.tab = memo.tab === "history" ? "history" : "script";
    this.etab = memo.etab === "media" ? "media" : "text"; // вкладка полей: надпись или картинка и видео
    this.scriptId = memo.script ?? null;
    this.cueId = memo.cue ?? null;         // выбранная надпись сценария; null — быстрая надпись
    this.draft = normalizeCue(memo.draft); // быстрая надпись: переживает закрытие окна и F5
    this.cue = this.draft;                 // то, что сейчас в полях
    this.marked = new Set(Array.isArray(memo.marked) ? memo.marked.filter((x) => typeof x === "string") : []); // отмечены для рассылки
    this.tune = false;
    this.history = this.#readHistory();
    this.dirty = false;
    this.saveSoon = foundry.utils.debounce(() => this.flush(), 600);
    this.preloadSoon = foundry.utils.debounce(() => this.#autoPreload(), 300);
  }

  #readHistory() {
    const h = store.readHistory();
    if (Array.isArray(h)) return h.map(normalizeCue);
    const old = migrateHistory(store.readOldHistory()).slice(-MAX_HISTORY);
    store.writeHistory(old);
    store.dropOldHistory();
    return old;
  }

  get script() { return store.data.scripts.find((s) => s.id === this.scriptId) ?? store.data.scripts[0] ?? null; }
  $(sel) { return this.element?.querySelector(sel) ?? null; }

  /* ───────────── Каркас ───────────── */

  async _renderHTML() {
    const el = document.createElement("div");
    el.className = "ntr-app";
    el.innerHTML = `
      <aside class="ntr-side" hidden></aside>
      <section class="ntr-edit"></section>
      <section class="ntr-view">
        <div class="ntr-stage"></div>
        <div class="ntr-tiles"></div>
        <div class="ntr-fx"></div>
        <footer class="ntr-foot"><button type="button" class="ntr-btn" data-do="play">${ico("rotate-right")}${L("Play")}</button>
          <span class="ntr-hint"></span><span class="ntr-live" hidden>${ico("eye")}<span></span></span></footer>
      </section>`;
    return el;
  }

  _replaceHTML(result, content) {
    if (!content.querySelector(".ntr-app")) content.replaceChildren(result); // повторный render — только поднять окно
  }

  _onFirstRender() {
    const el = this.element;
    el.addEventListener("click", (e) => this.#click(e));
    el.addEventListener("input", (e) => this.#input(e));
    for (const type of ["pointerover", "focusin"]) el.addEventListener(type, (e) => this.#tryFx(e.target.closest?.(".ntr-fx button")));
    for (const type of ["pointerout", "focusout"]) el.addEventListener(type, (e) => { if (e.target.closest?.(".ntr-fx button")) this.#tryFx(null); });
    el.addEventListener("change", (e) => this.#change(e));
    el.addEventListener("pointerdown", (e) => this.#dragCaption(e));
    el.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches(".ntr-row")) { e.preventDefault(); e.target.click(); }
    });
    el.addEventListener("dblclick", (e) => {
      if (!e.target.closest(".ntr-stage .ntr-cap") || !this.cue.pos) return;
      this.cue.pos = null;
      this.#touch(); this.drawStage();
    });
    el.addEventListener("dragstart", (e) => {
      const id = e.target.closest?.("[data-cue]")?.dataset.cue;
      if (!id) return;
      this.dragId = id;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "");
    });
    const unmark = () => el.querySelectorAll(".ntr-drop").forEach((x) => x.classList.remove("ntr-drop"));
    el.addEventListener("dragend", () => { this.dragId = null; unmark(); });
    el.addEventListener("dragover", (e) => {
      if (!this.dragId) return; // preventDefault на всей странице делает ядро
      unmark();
      e.target.closest("[data-cue]")?.classList.add("ntr-drop");
    });
    el.addEventListener("drop", (e) => { unmark(); this.#drop(e); });
    if (store.loaded) this.#pick(this.cueId); // пока окно было закрыто, сценарий мог уйти вперёд
    this.#resize();
    this.#redraw();
    this.drawLive();
    this.snapMap();
    if (!store.loaded) store.load().then(() => {
      if (!this.element?.isConnected) return;
      this.#pick(this.cueId);
      this.#redraw();
    }, (e) => {
      console.error("burn-cinema | нарратор: сценарии не прочитаны", e);
      ui.notifications.error(L("LoadFailed"));
    });
  }

  _onClose() {
    this.flush();
    if (this.mapUrl) URL.revokeObjectURL(this.mapUrl);
    this.mapUrl = null;
  }

  /** Панель сценария добавляет окну свою ширину и забирает её же; размер, который выбрал ГМ, остаётся. */
  #resize() {
    const main = Math.max(W_MIN, this.position.width - this.sideWidth);
    const width = Math.min(window.innerWidth - 20, main + (this.side ? W_SIDE : 0));
    const height = Math.min(window.innerHeight - 20, Math.max(H_MIN, this.position.height));
    const at = (v, size, room) => Math.max(10, Math.min(Number.isFinite(v) ? v : (room - size) / 2, room - size - 10));
    this.setPosition({ width, height, left: at(this.position.left, width, window.innerWidth), top: at(this.position.top, height, window.innerHeight) });
    this.sideWidth = Math.max(0, this.position.width - main); // ядро могло дать меньше, чем просили
  }

  /** Снимок карты, как её сейчас видит ГМ: на нём и стоит предпросмотр. */
  async snapMap() {
    if (!this.element?.isConnected || !canvas?.ready) return;
    try {
      const r = canvas.app.renderer;
      const c = new OffscreenCanvas(960, Math.round(960 * r.view.height / r.view.width));
      r.render(canvas.app.stage); // снять холст можно только в том же кадре, что и нарисован
      c.getContext("2d").drawImage(r.view, 0, 0, c.width, c.height);
      const url = URL.createObjectURL(await c.convertToBlob({ type: "image/webp", quality: 0.85 }));
      if (!this.element?.isConnected) { URL.revokeObjectURL(url); return; }
      if (this.mapUrl) URL.revokeObjectURL(this.mapUrl);
      this.mapUrl = url;
      this.element.style.setProperty("--ntr-map", `url("${url}")`);
    } catch (e) { console.warn("burn-cinema | нарратор: нет снимка карты", e); }
  }

  /* ───────────── Надпись в полях ───────────── */

  /** Выбрать надпись сценария (id) или быструю (null). */
  #pick(id) {
    this.flush();
    const c = this.script?.cues.find((x) => x.id === id);
    this.cueId = c?.id ?? null;
    this.cue = c ? { id: c.id, ...normalizeCue(c) } : this.draft;
    this.fresh = true; // надпись ещё не трогали: её «Кому» — то, что задумано
    this.#memo();
    this.preloadSoon();
  }

  /** Поле изменилось: запишем, когда ГМ перестанет печатать. */
  #touch() { this.dirty = true; this.fresh = false; this.saveSoon(); }

  /** Записать несохранённое сейчас. */
  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    if (this.cueId) {
      const scriptId = this.script?.id, { cueId } = this, copy = normalizeCue(this.cue);
      store.update((d) => {
        const c = d.scripts.find((s) => s.id === scriptId)?.cues.find((x) => x.id === cueId);
        if (c) Object.assign(c, structuredClone(copy));
      });
      this.drawSide();
    } else this.draft = this.cue;
    this.#memo();
  }

  #memo() {
    store.writeMemo({ side: this.side, tab: this.tab, etab: this.etab, script: this.scriptId, cue: this.cueId, draft: normalizeCue(this.draft), marked: [...this.marked] });
  }

  /** Файл переписал другой ГМ. */
  storeChanged() {
    if (!this.rendered) return;
    const c = this.cueId && this.script?.cues.find((x) => x.id === this.cueId);
    if (this.cueId && !c) { this.dirty = false; this.#pick(null); } // надпись удалили
    else if (c && !this.dirty) this.cue = { id: c.id, ...normalizeCue(c) };
    if (!document.activeElement?.closest(".ntr-edit")) this.drawEdit(); // не выбивать из поля
    this.drawTiles(); this.drawFx(); this.drawStage(); this.drawSide();
    this.preloadSoon();
  }

  /**
   * Ближайшие картинки и видео — выбранная надпись и следующая — и отмеченные для рассылки игроки скачивают заранее.
   * Надпись, которую сейчас правят, — только после нового выбора или показа: пока Мастер
   * не выбрал «Кому», она адресована всем, и личный файл ушёл бы каждому.
   */
  #autoPreload() {
    if (!this.rendered) return;
    const list = [], c = this.cue, cues = this.script?.cues ?? [];
    if (c.media.src && this.fresh) list.push({ src: c.media.src, to: c.to });
    // отмеченные для рассылки: вот-вот покажут разом; в очереди сразу за выбранной (а она — по правилу выше)
    for (const x of cues) if (this.marked.has(x.id) && x.media.src && x.id !== this.cueId) list.push({ src: x.media.src, to: x.to });
    const nearest = list.length + 2 - (c.media.src && this.fresh ? 1 : 0);
    const from = this.cueId ? cues.findIndex((x) => x.id === this.cueId) + 1 : cues.findIndex((x) => !x.shown);
    for (let i = Math.max(0, from); from >= 0 && i < cues.length && list.length < nearest; i++) {
      if (cues[i].media.src && !cues[i].shown && !this.marked.has(cues[i].id)) list.push({ src: cues[i].media.src, to: cues[i].to });
    }
    preloadFor(list, "auto");
  }

  /** Кнопка: весь сценарий заранее. */
  #preloadScript() {
    const list = (this.script?.cues ?? []).filter((x) => x.media.src && !x.shown).map((x) => ({ src: x.media.src, to: x.to }));
    if (!list.length) { ui.notifications.info(L("PreloadNone")); return; }
    preloadFor(list, "manual");
    ui.notifications.info(LF("PreloadStarted", { n: new Set(list.map((x) => x.src)).size }));
  }

  /** Отметки «скачано заранее»: у плиток «Кому» и на вкладке «Картинка и видео». */
  drawReady() {
    if (!this.rendered) return;
    const { src } = this.cue.media, list = src ? readiness(src, this.cue.to) : [];
    const pct = (r) => r.state === "loading" && r.pct >= 0;
    const tip = (r) => pct(r) ? `${L(`Ready.loading`)} · ${r.pct}%` : L(`Ready.${r.state}`);
    const mark = (r) => pct(r) ? `<em>${r.pct}%</em>` : ico({ ready: "check", loading: "arrow-down", error: "triangle-exclamation", big: "cloud", full: "cloud", wait: "hourglass" }[r.state] ?? "hourglass");
    for (const b of this.element.querySelectorAll(".ntr-to [data-u]")) {
      b.querySelector(".ntr-rd")?.remove();
      const r = list.find((x) => x.user.id === b.dataset.u);
      if (r) b.insertAdjacentHTML("beforeend", `<span class="ntr-rd ntr-st-${r.state}" data-tooltip="${esc(tip(r))}">${mark(r)}</span>`);
    }
    const box = this.$(".ntr-ready");
    if (!box) return;
    box.parentElement.hidden = !list.length;
    box.innerHTML = list.map((r) => `<span class="ntr-chip ntr-st-${r.state}" data-tooltip="${esc(`${r.user.name} · ${tip(r)}`)}">${mark(r)}<b>${esc(r.user.character?.name ?? r.user.name)}</b></span>`).join("");
  }

  #redraw(play = false) { this.drawEdit(); this.drawTiles(); this.drawFx(); this.drawStage(play); this.drawSide(); }

  /* ───────────── Экран и виды ───────────── */

  drawStage(play = false) {
    const stage = this.$(".ntr-stage"), { cue } = this;
    if (!stage) return;
    const item = buildItem(cue, { play, media: false });
    const key = cue.media.src && `${cue.media.src}|${cue.media.fit}`;
    if ((this.stageMedia?.key ?? "") !== key || (key && !this.stageMedia.el.isConnected)) {
      stage.querySelector(".ntr-media")?.remove();
      this.stageMedia = key ? { key, el: buildMedia(cue.media, { as: "preview" }) } : null;
      if (key) stage.prepend(this.stageMedia.el);
    }
    stage.querySelector(".ntr-item")?.remove(); // видео под надписью не трогаем: оно бы начиналось заново
    stage.append(item);
    fitItem(item, cue);
    const free = FREE.has(cue.look);
    stage.classList.toggle("ntr-movable", free);
    this.$(".ntr-hint").textContent = free ? L("DragHint") : "";
  }

  #thumb(cue, sample) {
    const box = document.createElement("div"), item = buildItem({ ...cue, text: sample }, { media: false });
    item.classList.add("ntr-mini");
    box.className = "ntr-thumb";
    if (cue.media.src) box.append(buildMedia(cue.media, { as: "thumb" }));
    box.append(item);
    return box;
  }

  drawTiles() {
    const root = this.$(".ntr-tiles"), own = store.data.looks;
    if (!root) return;
    const ownId = own.some((l) => l.id === this.cue.own) ? this.cue.own : "";
    const list = [...LOOKS.map((look) => ({ look, name: L(`Looks.${look}`) })), ...own.map((l) => ({ ...l, own: l.id }))];
    root.replaceChildren(...list.map((l) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ntr-tile";
      b.dataset.do = "look"; b.dataset.look = l.look;
      if (l.own) b.dataset.own = l.own;
      b.setAttribute("aria-pressed", ownId ? l.own === ownId : !l.own && l.look === this.cue.look);
      const sample = normalizeCue({ look: l.look, style: l.style, pos: l.pos, name: L("SampleName"), kick: L("SampleKick"), img: this.cue.img });
      b.append(this.#thumb(sample, L(`Samples.${l.look}`)), l.name);
      if (l.own) b.insertAdjacentHTML("beforeend", `<span class="ntr-x" data-do="look-del" data-own="${esc(l.own)}" data-tooltip="${L("Delete")}">${ico("xmark")}</span>`);
      return b;
    }));
    root.insertAdjacentHTML("beforeend", `<button type="button" class="ntr-tile ntr-add" data-do="look-save" data-tooltip="${L("SaveLookHint")}"><div class="ntr-thumb">${ico("floppy-disk")}</div>${L("SaveLook")}</button>`);
  }

  /** Эффекты на тексте: под курсором название само его показывает. */
  drawFx() {
    const root = this.$(".ntr-fx"), { fx, power } = this.cue.style;
    if (!root) return;
    this.#tryFx(null);
    root.innerHTML = ["", ...EFFECTS].map((id) => `<button type="button" data-do="fx" data-v="${id}" aria-pressed="${fx === id}"><span>${id ? L(`Effects.${id}`) : L("NoEffect")}</span></button>`).join("")
      + (fx ? `<label>${L("Power")}<span class="ntr-range"><input type="range" data-s="power" min="25" max="200" step="5" value="${power}"><output>${power}%</output></span></label>` : "");
  }

  #tryFx(button) {
    if (button && button === this.fxOn?.button) return;
    if (this.fxOn) {
      this.fxOn.run.stop();
      if (this.fxOn.span.isConnected) this.fxOn.span.replaceWith(this.fxOn.clean);
      this.fxOn = null;
    }
    const span = button?.dataset.v && button.querySelector("span");
    if (!span) return;
    const clean = span.cloneNode(true);
    dressFx(span, button.dataset.v);
    this.fxOn = { button, span, clean, run: startFx(span, { fx: button.dataset.v, appear: 0.6 }) };
  }

  drawLive() {
    const el = this.$(".ntr-live"), to = el && liveTo();
    if (!el) return;
    el.hidden = !to;
    if (to) el.lastElementChild.textContent = LF("OnScreen", { who: this.#names(to) });
  }

  #names(to) {
    return to.length ? to.map((id) => game.users.get(id)).filter(Boolean).map((u) => u.character?.name ?? u.name).join(", ") : L("All");
  }

  /* ───────────── Поля ───────────── */

  drawEdit() {
    const root = this.$(".ntr-edit");
    if (!root) return;
    const c = this.cue, cues = this.script?.cues ?? [], at = this.cueId ? cues.findIndex((x) => x.id === this.cueId) : -1;
    const scroll = root.querySelector(".ntr-fields")?.scrollTop ?? 0;
    const etab = (id, icon, label) => `<button type="button" data-do="etab" data-v="${id}" aria-pressed="${this.etab === id}">${ico(icon)}${label}</button>`;
    const mark = c.media.src ? ` <b class="ntr-dot" aria-hidden="true"></b>` : "";
    root.innerHTML = `
      <nav class="ntr-tabs ntr-etabs">${etab("text", "font", L("TabText"))}${etab("media", "photo-film", L("TabMedia") + mark)}</nav>
      <div class="ntr-fields">
        <div class="ntr-head">
          <button type="button" class="ntr-btn" data-do="side" aria-pressed="${this.side}">${ico("list-ol")}${L("Script")}</button>
          ${at >= 0 ? `<span>${LF("CueNum", { n: at + 1, of: cues.length })}</span>`
            : `<button type="button" class="ntr-btn" data-do="to-script" data-tooltip="${L("ToScriptHint")}">${ico("plus")}${L("ToScript")}</button>`}
        </div>
        ${this.etab === "media" ? this.#mediaFields(c.media) : `
        ${c.look === "chapter" ? `<label class="ntr-f"><span>${L("Kick")}</span><input type="text" data-f="kick" maxlength="300" value="${esc(c.kick)}"></label>${this.#skyFields(c.style)}` : ""}
        ${c.look === "line" ? `<div class="ntr-f"><span>${L("Speaker")}</span><div class="ntr-who-row">
          <button type="button" class="ntr-face" data-do="face" data-tooltip="${L("FaceHint")}">${ico(c.img ? "image" : "user-plus")}</button>
          <div><input type="text" data-f="name" maxlength="300" value="${esc(c.name)}" placeholder="${L("SpeakerName")}">
          <button type="button" class="ntr-btn" data-do="from-token">${ico("bullseye")}${L("FromToken")}</button></div></div></div>` : ""}
        <label class="ntr-f"><span>${L("Text")}</span><textarea data-f="text" maxlength="5000" placeholder="${L("TextPlaceholder")}">${esc(c.text)}</textarea></label>
        <div class="ntr-f"><span>${L("To")}</span><div class="ntr-to"></div></div>
        <div class="ntr-f"><span>${L("Hold")}</span>${tillEnd(c) ? `<p class="ntr-note">${ico("film")}${c.media.dur ? LF("HoldVideoLen", { len: clock(c.media.dur) }) : L("HoldVideo")}</p>` : `<div class="ntr-seg">
          <button type="button" data-do="hold" data-v="auto" aria-pressed="${c.hold === "auto"}">${L("HoldAuto")}</button>
          <label class="${c.hold > 0 ? "on" : ""}"><input type="number" data-f="hold" min="1" max="600" value="${c.hold > 0 ? c.hold : ""}" placeholder="10">${L("Sec")}</label>
          <button type="button" data-do="hold" data-v="0" aria-pressed="${c.hold === 0}">${L("HoldKeep")}</button></div>`}</div>
        <button type="button" class="ntr-btn ntr-tune" data-do="tune" aria-expanded="${this.tune}">${ico("sliders")}${L("Tune")}${ico(this.tune ? "chevron-up" : "chevron-down")}</button>
        ${this.tune ? this.#tuning(c) : ""}`}
      </div>
      <div class="ntr-act"><button type="button" class="ntr-btn ntr-send" data-do="send">${ico("play")}<span></span></button>
        <button type="button" class="ntr-btn" data-do="clear" data-tooltip="${L("ClearHint")}">${L("Clear")}</button></div>`;
    root.querySelector(".ntr-fields").scrollTop = scroll;
    if (this.etab === "media") { this.$(".ntr-act .ntr-send span").textContent = c.to.length ? LF("SendTo", { who: this.#names(c.to) }) : L("Send"); this.drawReady(); }
    else this.drawTargets();
    this.#drawFace();
  }

  /** Вкладка «Картинка и видео». */
  #mediaFields(m) {
    const video = isVideo(m.src);
    const thumb = m.src ? `${ico(video ? "film" : "image")}<span class="ntr-x" data-do="media-del" data-tooltip="${L("Delete")}">${ico("xmark")}</span>` : ico("plus");
    return `<div class="ntr-f"><span>${L("Media")}</span><div class="ntr-who-row">
        <button type="button" class="ntr-face ntr-media-face" data-do="media-browse" data-tooltip="${L("MediaHint")}">${thumb}</button>
        <div><input type="text" data-m="src" maxlength="2000" value="${esc(m.src)}" placeholder="${L("MediaPath")}" aria-label="${L("Media")}">
        <button type="button" class="ntr-btn" data-do="media-browse">${ico("folder-open")}${L("MediaBrowse")}</button></div></div></div>
      ${m.src ? `<div class="ntr-f" hidden><span>${L("ReadyTitle")}</span><div class="ntr-ready"></div></div>` : ""}
      ${m.src ? `<div class="ntr-f"><span>${L("Fit")}</span><div class="ntr-seg">${FITS.map((f) =>
        `<button type="button" data-do="fit" data-v="${f}" aria-pressed="${m.fit === f}" data-tooltip="${L(`Fits.${f}Hint`)}">${L(`Fits.${f}`)}</button>`).join("")}</div></div>` : ""}
      ${video ? `<div class="ntr-tuning">
        <label>${L("Volume")}<span class="ntr-range"><input type="range" data-m="vol" min="0" max="100" step="5" value="${m.vol}"><output>${m.vol}%</output></span></label>
        <label class="ntr-check"><input type="checkbox" data-m="loop"${m.loop ? " checked" : ""}>${L("Loop")}</label></div>
        <p class="ntr-note">${L(m.loop ? "LoopOn" : "LoopOff")}</p>` : ""}`;
  }

  /** Картинка или видео: миниатюра в поле. */
  async #drawMediaFace() {
    const el = this.$(".ntr-media-face"), { media } = this.cue;
    if (!el || !media.src) return;
    const box = buildMedia({ ...media, fit: "cover" }, { as: "thumb" });
    el.prepend(box);
    await box.ready;
    const pic = box.querySelector(".ntr-pic"), shown = pic.naturalWidth > 0 || pic.readyState >= 2;
    if (!shown) box.remove(); // файла нет — остаётся значок
    else if (el.isConnected && this.cue.media.src === media.src) el.querySelector(":scope > i")?.remove();
  }

  /** Новый файл: узнать длину видео, перерисовать поля и экран. */
  async #setMedia(src) {
    const m = this.cue.media;
    const want = m.src = String(src ?? "").trim().slice(0, 2000);
    m.dur = 0;
    this.#touch(); this.drawEdit(); this.drawStage(); this.preloadSoon();
    if (!isVideo(m.src)) return;
    const v = document.createElement("video");
    v.preload = "metadata";
    const dur = await new Promise((ok) => {
      v.onloadedmetadata = () => ok(v.duration);
      v.onerror = () => ok(0);
      v.src = m.src;
    });
    v.removeAttribute("src"); v.load();
    if (this.cue.media !== m || m.src !== want) return; // пока ждали, выбрали другое
    m.dur = Number.isFinite(dur) ? Math.round(dur * 10) / 10 : 0;
    this.#touch();
    if (!document.activeElement?.matches(".ntr-edit :is(textarea, input[type=text])")) this.drawEdit(); // не выбивать из поля
  }

  /** Рисунок главы: знак и цвет. */
  #skyFields(s) {
    return `<div class="ntr-sky-row"><div class="ntr-f"><span>${L("Sign")}</span><div class="ntr-seg ntr-pick">${SIGNS.map((v) =>
      `<button type="button" data-do="sign" data-v="${v}" aria-pressed="${s.sign === v}" data-tooltip="${L(`Signs.${v}`)}" aria-label="${L(`Signs.${v}`)}">${signIcon(v) || ico("ban")}</button>`).join("")}</div></div>
      <div class="ntr-f"><span>${L("Tone")}</span><div class="ntr-color"><input type="color" data-s="tone" value="${skyColors(s.tone)[0]}" aria-label="${L("Tone")}"><button type="button" data-do="uncolor" data-v="tone"${s.tone ? "" : " hidden"} data-tooltip="${L("AsLook")}" aria-label="${L("AsLook")}">${ico("xmark")}</button></div></div></div>`;
  }

  #tuning({ look, over, style: s }) {
    const asLook = ["", L("AsLook")], anims = (list) => list.map((a) => [a, L(`Anim.${a}`)]);
    const color = (key, def, none) => `<div>${L(key === "color" ? "Color" : "Outline")}<span class="ntr-color"><input type="color" data-s="${key}" value="${s[key] || def}"><button type="button" data-do="uncolor" data-v="${key}"${s[key] ? "" : " hidden"} data-tooltip="${none}">${ico("xmark")}</button><em${s[key] ? " hidden" : ""}>${none}</em></span></div>`;
    return `<div class="ntr-tuning">
      <label>${L("Font")}<select data-s="font">${opts([asLook, ...FONTS.map((f) => [f, f])], s.font)}</select></label>
      <label>${L("Size")}<span class="ntr-range"><input type="range" data-s="size" min="40" max="250" step="5" value="${s.size}"><output>${s.size}%</output></span></label>
      ${look === "line" || look === "letter" ? "" : `<label>${L("Width")}<span class="ntr-range"><input type="range" data-s="width" min="20" max="100" step="5" value="${s.width || 70}"><output>${s.width ? `${s.width}%` : L("Auto")}</output></span></label>`}
      ${color("color", "#ffffff", L("AsLook"))}
      ${color("outline", "#000000", L("None"))}
      <label>${L("Align")}<select data-s="align">${opts([asLook, ...ALIGN.map((a) => [a, L(`Aligns.${a}`)])], s.align)}</select></label>
      <label>${L("AnimIn")}<select data-s="animIn">${opts([asLook, ...anims(ANIM_IN)], s.animIn)}</select></label>
      <label>${L("InSec")}<input type="number" data-s="inSec" min="0" max="20" step="0.5" value="${s.inSec ?? ""}" placeholder="${L("Auto")}"></label>
      <label>${L("AnimOut")}<select data-s="animOut">${opts(anims(ANIM_OUT), s.animOut)}</select></label>
      <label class="ntr-check"><input type="checkbox" data-f="over"${over ? " checked" : ""}>${L("Over")}</label>
    </div>`;
  }

  async #drawFace() {
    this.#drawMediaFace();
    const el = this.$(".ntr-face:not(.ntr-media-face)"), src = this.cue.img;
    if (!el || !src) return;
    const f = await figure(src);
    if (f && el.isConnected && this.cue.img === src) {
      el.innerHTML = `<img src="${esc(f.url)}" alt=""><span class="ntr-x" data-do="face-del" data-tooltip="${L("Delete")}">${ico("xmark")}</span>`;
    }
  }

  /** Игроки все, и те, кого сейчас нет: сценарий пишут до игры. */
  drawTargets() {
    const root = this.$(".ntr-to");
    if (!root) return;
    const to = new Set(this.cue.to), players = game.users.filter((u) => !u.isGM);
    root.innerHTML = `<button type="button" data-do="to" data-u="" aria-pressed="${!to.size}"><b>${ico("users")}</b>${L("All")}</button>`
      + players.map((u) => `<button type="button" data-do="to" data-u="${u.id}" aria-pressed="${to.has(u.id)}"${u.active ? "" : ' class="ntr-away"'} data-tooltip="${esc(u.active ? u.name : `${u.name} · ${L("Away")}`)}"><b>${ico("user")}</b><span>${esc(u.character?.name ?? u.name)}</span></button>`).join("");
    for (const u of players) {
      figure(actorArt(u.character) || u.avatar, { size: 400, head: true }).then((f) => {
        const b = f && root.querySelector(`[data-u="${u.id}"] b`);
        if (b) b.innerHTML = `<img src="${esc(f.url)}" alt="">`;
      });
    }
    this.$(".ntr-act .ntr-send span").textContent = to.size ? LF("SendTo", { who: this.#names(this.cue.to) }) : L("Send");
    this.drawReady();
  }

  /* ───────────── Боковая панель ───────────── */

  drawSide() {
    const root = this.$(".ntr-side");
    if (!root) return;
    root.hidden = !this.side;
    if (!this.side) { root.replaceChildren(); return; }
    const scroll = root.querySelector(".ntr-list")?.scrollTop ?? 0;
    const tab = (id, label) => `<button type="button" data-do="tab" data-v="${id}" aria-pressed="${this.tab === id}">${label}</button>`;
    const tool = (act, icon, tip) => `<button type="button" data-do="${act}" data-tooltip="${L(tip)}">${ico(icon)}</button>`;
    const { script } = this;
    root.innerHTML = `<nav class="ntr-tabs">${tab("script", L("Script"))}${tab("history", L("History"))}</nav>
      ${this.tab === "history" ? `<div class="ntr-list">${this.history.length ? "" : `<p class="ntr-empty">${L("HistoryEmpty")}</p>`}</div>` : `
      ${script ? `<div class="ntr-scripts"><select data-scripts aria-label="${L("Script")}">${opts(store.data.scripts.map((s) => [s.id, s.name]), script.id)}</select>
        ${tool("script-preload", "cloud-arrow-down", "PreloadHint")}${tool("script-rename", "pen", "Rename")}${tool("script-del", "trash", "Delete")}${tool("script-new", "plus", "ScriptNew")}</div>` : ""}
      <div class="ntr-list">
        <div class="ntr-row ntr-quick" role="button" tabindex="0" data-do="cue" data-id="" aria-pressed="${!this.cueId}">${ico("bolt")}${L("Quick")}</div>
        ${script?.cues.length ? "" : `<p class="ntr-empty">${L("ScriptEmpty")}</p>`}</div>
      ${this.#batchBar(script)}
      <div class="ntr-side-foot"><button type="button" class="ntr-btn" data-do="cue-new">${ico("plus")}${L("CueNew")}</button>
        <button type="button" class="ntr-btn ntr-icon" data-do="cue-media" data-tooltip="${L("CueMediaHint")}" aria-label="${L("CueMediaHint")}">${ico("photo-film")}</button>
        ${script?.cues.some((c) => c.shown) ? `<button type="button" class="ntr-btn" data-do="rewind" data-tooltip="${L("RewindHint")}">${ico("backward-step")}${L("Rewind")}</button>` : ""}</div>`}`;
    const list = root.querySelector(".ntr-list");
    if (this.tab === "history") list.append(...this.history.map((c, i) => this.#row(c, { act: "history", id: i })).reverse());
    else list.append(...(script?.cues ?? []).map((c) => this.#row(c, { act: "cue", id: c.id, shown: c.shown })));
    list.scrollTop = scroll;
  }

  /** Отмеченные надписи сценария: показать разом, каждую своим. */
  #batchBar(script) {
    const marked = (script?.cues ?? []).filter((c) => this.marked.has(c.id));
    if (!marked.length) return "";
    const pool = game.users.filter((u) => !u.isGM).map((u) => u.id);
    const twice = [...new Set(batchPlan(marked, pool).items.flatMap((x) => x.again))];
    return `<div class="ntr-batch"><div><button type="button" class="ntr-btn ntr-send" data-do="batch-send">${ico("play")}<span>${LF("BatchSend", { n: marked.length })}</span></button>
      <button type="button" class="ntr-btn ntr-icon" data-do="batch-clear" data-tooltip="${L("BatchClear")}" aria-label="${L("BatchClear")}">${ico("xmark")}</button></div>
      ${twice.length ? `<p class="ntr-note">${ico("layer-group")}${esc(LF("BatchTwice", { who: this.#names(twice) }))}</p>` : ""}</div>`;
  }

  #row(c, { act, id, shown = false }) {
    const row = document.createElement("div");
    row.className = `ntr-row${shown ? " ntr-shown" : ""}`;
    row.dataset.do = act; row.dataset.id = id;
    row.role = "button"; row.tabIndex = 0;
    if (act === "cue") { row.dataset.cue = id; row.draggable = true; row.setAttribute("aria-pressed", id === this.cueId); }
    const kind = c.media.src && !c.text.trim() && !(c.look === "chapter" && c.kick.trim()) ? L(isVideo(c.media.src) ? "Video" : "Picture") : L(`Looks.${c.look}`);
    const label = [shown ? L("Shown") : kind, c.to.length ? this.#names(c.to) : ""].filter(Boolean).join(" · ");
    row.append(this.#thumb(c, brief(c.text)));
    if (act === "cue") {
      const on = this.marked.has(id);
      row.insertAdjacentHTML("beforeend", `<button type="button" class="ntr-mark" data-do="mark" data-id="${esc(id)}" aria-pressed="${on}" data-tooltip="${L("Mark")}" aria-label="${L("Mark")}">${ico(on ? "square-check" : "square")}</button>
        <button type="button" class="ntr-go" data-do="cue-send" data-id="${esc(id)}" data-tooltip="${L("CueSend")}" aria-label="${L("CueSend")}">${ico("play")}</button>`);
    }
    const icon = shown ? ico("check") : c.media.src ? ico(isVideo(c.media.src) ? "film" : "image") : "";
    row.insertAdjacentHTML("beforeend", `<span><b>${esc(c.text || c.kick || (c.media.src ? fileName(c.media.src) : L("NoText")))}</b><small>${icon}${esc(label)}</small></span>
      <button type="button" class="ntr-x" data-do="${act}-del" data-id="${esc(id)}" data-tooltip="${L("Delete")}">${ico("xmark")}</button>`);
    return row;
  }

  /* ───────────── Действия ───────────── */

  #click(e) {
    const b = e.target.closest("[data-do]");
    if (!b) return;
    const { v, id } = b.dataset, c = this.cue;
    switch (b.dataset.do) {
      case "play": this.snapMap(); this.drawStage(true); break;
      case "send": this.send(); break;
      case "clear": clearScreens(); break;
      case "tune": this.tune = !this.tune; this.drawEdit(); break;
      case "side": this.side = !this.side; this.#memo(); this.#resize(); this.#redraw(); break;
      case "tab": this.tab = v; this.#memo(); this.drawSide(); break;
      case "etab": this.etab = v; this.#memo(); this.drawEdit(); break;
      case "media-browse": this.#browseMedia(); break;
      case "media-del": e.stopPropagation(); this.#setMedia(""); break;
      case "fit": c.media.fit = v; this.#touch(); this.drawEdit(); this.drawStage(); break;
      case "cue-media": this.#addCue(null); this.etab = "media"; this.#memo(); this.drawEdit(); this.#browseMedia(); break;
      case "hold": c.hold = v === "0" ? 0 : "auto"; this.#touch(); this.drawEdit(); break;
      case "uncolor": c.style[v] = ""; this.#touch(); this.drawEdit(); this.drawStage(); break;
      case "fx": c.style.fx = v; this.#touch(); this.drawFx(); this.drawStage(true); break;
      case "sign": c.style.sign = v; this.#touch(); this.drawEdit(); this.drawStage(); break;
      case "to": this.#toggleTarget(b.dataset.u); break;
      case "look": this.#setLook(b.dataset.look, b.dataset.own); break;
      case "look-save": this.#saveLook(); break;
      case "look-del": this.#deleteLook(b.dataset.own); break;
      case "face": this.#browseFace(); break;
      case "face-del": c.img = ""; this.#touch(); this.#redraw(); break;
      case "from-token": this.#fromToken(); break;
      case "cue": this.#pick(id || null); this.#redraw(true); break;
      case "cue-new": this.#addCue(null); break;
      case "to-script": this.#addCue(c); break;
      case "cue-del": this.#deleteCue(id); break;
      case "cue-send": this.#pick(id); this.send(); break;
      case "mark": if (!this.marked.delete(id)) this.marked.add(id); this.#memo(); this.drawSide(); this.preloadSoon(); break;
      case "batch-clear": this.marked.clear(); this.#memo(); this.drawSide(); this.preloadSoon(); break;
      case "batch-send": this.#sendBatch(); break;
      case "rewind": this.#rewind(); break;
      case "script-new": this.#nameScript(null); break;
      case "script-rename": this.#nameScript(this.script); break;
      case "script-preload": this.#preloadScript(); break;
      case "script-del": this.#deleteScript(); break;
      case "history":
        this.#pick(null);
        this.draft = this.cue = normalizeCue(this.history[+id]);
        this.#touch(); this.#redraw(true); this.preloadSoon();
        break;
      case "history-del": this.history.splice(+id, 1); store.writeHistory(this.history); this.drawSide(); break;
    }
  }

  #input(e) {
    const { f, s } = e.target.dataset, c = this.cue, v = e.target.value;
    if (f === "text" || f === "kick" || f === "name") c[f] = v;
    else if (f === "over") c.over = e.target.checked;
    else if (e.target.dataset.m === "vol") {
      c.media.vol = normalizeCue({ media: { vol: +v } }).media.vol;
      e.target.parentElement.querySelector("output").textContent = `${c.media.vol}%`;
      this.#touch();
      return;
    }
    else if (f === "hold") {
      c.hold = v === "" ? "auto" : Math.max(1, normalizeCue({ hold: +v }).hold);
      e.target.parentElement.classList.toggle("on", c.hold > 0);
      this.$('[data-do="hold"][data-v="auto"]').setAttribute("aria-pressed", c.hold === "auto");
      this.$('[data-do="hold"][data-v="0"]').setAttribute("aria-pressed", false);
    } else if (s) {
      c.style = normalizeCue({ style: { ...c.style, [s]: v } }).style;
      const out = e.target.parentElement.querySelector("output");
      if (out) out.textContent = `${v}%`;
      if (e.target.type === "color") { // поля не перерисовываем: пропал бы щелчок, которым закрыли палитру
        for (const el of e.target.parentElement.querySelectorAll("button, em")) el.hidden = el.tagName === "EM";
      }
    } else return;
    this.#touch();
    if (f !== "hold" && f !== "over") this.drawStage(s === "animIn" || s === "inSec");
  }

  #change(e) {
    if ("scripts" in e.target.dataset) { this.flush(); this.scriptId = e.target.value; this.#pick(null); this.#redraw(); }
    const { m } = e.target.dataset;
    if (m === "src") this.#setMedia(e.target.value);
    if (m === "loop") { this.cue.media.loop = e.target.checked; this.#touch(); this.drawEdit(); }
  }

  #toggleTarget(id) {
    const to = new Set(id ? this.cue.to : []);
    if (id && !to.delete(id)) to.add(id);
    this.cue.to = [...to];
    this.#touch(); this.drawTargets(); this.preloadSoon();
  }

  #setLook(look, own) {
    const l = store.data.looks.find((x) => x.id === own);
    Object.assign(this.cue, normalizeCue({ ...this.cue, look, own: l?.id ?? "", style: l?.style ?? {}, pos: l?.pos ?? null }));
    this.#touch(); this.#redraw(true);
  }

  send() {
    this.flush();
    const cue = normalizeCue(this.cue);
    if (!hasContent(cue)) { ui.notifications.warn(L("EnterText")); return; }
    this.history.push(cue);
    if (this.history.length > MAX_HISTORY) this.history.shift();
    store.writeHistory(this.history);
    if (this.cueId) this.#pick(sendScriptCue(this.script.id, this.cue)); // и сразу следующая
    else sendCue(cue);
    this.#redraw();
  }

  /** Отмеченные надписи сценария — разом, каждую своим. */
  #sendBatch() {
    this.flush();
    const script = this.script, cues = (script?.cues ?? []).filter((c) => this.marked.has(c.id) && hasContent(c)); // пустую оставим отмеченной
    if (!cues.length) { ui.notifications.warn(L("EnterText")); return; }
    if (!sendScriptBatch(script.id, cues)) return;
    this.history.push(...cues.map((c) => normalizeCue(c)));
    this.history.splice(0, Math.max(0, this.history.length - MAX_HISTORY));
    store.writeHistory(this.history);
    for (const c of cues) this.marked.delete(c.id);
    this.#memo(); this.#redraw(); this.preloadSoon();
  }

  /** Горячая клавиша при открытом окне. */
  sendNext() {
    this.flush();
    const cue = this.script && pickCue(this.script.cues, this.cueId);
    if (!cue) { ui.notifications.info(L("ScriptOver")); return; }
    this.#pick(cue.id);
    this.send();
  }

  /* ───────────── Сценарий ───────────── */

  async #nameScript(script) {
    const name = await this.#ask(L(script ? "Rename" : "ScriptNew"), script?.name ?? "", L("ScriptName"));
    if (!name) return;
    const id = script?.id ?? store.newId();
    store.update((d) => {
      const s = d.scripts.find((x) => x.id === id);
      if (s) s.name = name; else if (!script) d.scripts.push({ id, name, cues: [] });
    });
    if (!script) { this.flush(); this.scriptId = id; this.#pick(null); }
    this.#redraw();
  }

  #addCue(from) {
    if (from && !hasContent(from)) { ui.notifications.warn(L("EnterText")); return; }
    this.flush();
    if (!this.script) { // первый сценарий заводится сам
      const id = store.newId(), name = L("ScriptFirst");
      store.update((d) => { d.scripts.push({ id, name, cues: [] }); });
      this.scriptId = id;
    }
    const id = store.newId(), sid = this.script.id, cue = normalizeCue(from);
    store.update((d) => { d.scripts.find((s) => s.id === sid)?.cues.push({ id, shown: false, ...structuredClone(cue) }); });
    if (from) { // быстрая надпись ушла в сценарий — поле свободно для следующей
      this.draft = this.cue = normalizeCue({ ...cue, text: "", media: {} });
      this.#memo();
      if (!this.side) ui.notifications.info(LF("ToScriptDone", { name: this.script.name }));
    } else this.#pick(id);
    this.#redraw();
    this.$(".ntr-list")?.scrollTo({ top: 1e6 });
    this.$('[data-f="text"]')?.focus();
  }

  async #deleteCue(id) {
    const sid = this.script?.id, c = this.script?.cues.find((x) => x.id === id);
    if (!c || (hasContent(c) && !await this.#confirm(LF("CueDelete", { text: brief(c.text || c.kick || fileName(c.media.src), 8) })))) return;
    if (this.cueId === id) { this.dirty = false; this.#pick(null); }
    if (this.marked.delete(id)) this.#memo();
    store.update((d) => {
      const s = d.scripts.find((x) => x.id === sid);
      if (s) s.cues = s.cues.filter((x) => x.id !== id);
    });
    this.#redraw();
  }

  #rewind() {
    const sid = this.script.id;
    store.update((d) => d.scripts.find((s) => s.id === sid)?.cues.forEach((x) => { x.shown = false; }));
    this.#pick(this.script.cues[0]?.id ?? null);
    this.#redraw();
  }

  async #deleteScript() {
    const s = this.script;
    if (!s || !await this.#confirm(LF("ScriptDelete", { name: s.name, n: s.cues.length }))) return;
    if (this.cueId) this.dirty = false;
    this.#pick(null);
    store.update((d) => { d.scripts = d.scripts.filter((x) => x.id !== s.id); });
    this.scriptId = null;
    this.#memo(); this.#redraw();
  }

  async #saveLook() {
    const cue = structuredClone(normalizeCue(this.cue));
    const cur = store.data.looks.find((l) => l.id === cue.own);
    const name = await this.#ask(L("SaveLook"), cur?.name ?? "", L("LookName"));
    if (!name) return;
    const id = store.data.looks.find((l) => l.name === name)?.id ?? store.newId(); // то же имя — переписать
    const { look, style, pos } = cue;
    store.update((d) => {
      const l = d.looks.find((x) => x.id === id);
      if (l) Object.assign(l, structuredClone({ look, style, pos })); else d.looks.push(structuredClone({ id, name, look, style, pos }));
    });
    this.cue.own = id;
    this.#touch(); this.drawTiles();
  }

  async #deleteLook(id) {
    const l = store.data.looks.find((x) => x.id === id);
    if (!l || !await this.#confirm(LF("LookDelete", { name: l.name }))) return;
    store.update((d) => { d.looks = d.looks.filter((x) => x.id !== id); });
    this.drawTiles();
  }

  /* ───────────── Кто говорит ───────────── */

  #speak(who) {
    const c = this.cue;
    if (c.look !== "line") Object.assign(c, normalizeCue({ ...c, look: "line", own: "", style: {}, pos: null }));
    Object.assign(c, who);
    this.#touch(); this.#redraw(true);
  }

  #fromToken() {
    const t = canvas?.tokens?.controlled[0]?.document;
    if (!t) { ui.notifications.warn(L("NoToken")); return; }
    this.#speak({ name: t.name, img: actorArt(t.actor, t) });
  }

  #browseMedia() {
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({ type: "imagevideo", current: this.cue.media.src, callback: (path) => this.#setMedia(path) }).browse();
  }

  #browseFace() {
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({ type: "image", current: this.cue.img, callback: (path) => this.#speak({ img: path }) }).browse();
  }

  async #drop(e) {
    const id = this.dragId;
    if (id) {
      this.dragId = null;
      if (!e.target.closest(".ntr-list")) return;
      const sid = this.script.id, before = e.target.closest("[data-cue]")?.dataset.cue;
      store.update((d) => { const s = d.scripts.find((x) => x.id === sid); if (s) s.cues = moveCue(s.cues, id, before); });
      this.flush(); this.drawSide(); this.drawEdit();
      return;
    }
    const drop = foundry.applications.ux.TextEditor.implementation.getDragEventData(e);
    const src = drop?.type === "Tile" && typeof drop.texture?.src === "string" ? drop.texture.src : ""; // файл из обзора файлов ядра
    if (src && (isVideo(src) || /\.(apng|avif|bmp|gif|jpe?g|png|svg|tiff|webp)(\?.*)?$/i.test(src))) {
      this.etab = "media"; this.#memo();
      this.#setMedia(src);
      return;
    }
    if (drop?.type !== "Actor") return;
    const actor = await fromUuid(drop.uuid);
    if (actor) this.#speak({ name: actor.name, img: actorArt(actor) });
  }

  /* ───────────── Перетаскивание надписи по экрану ───────────── */

  #dragCaption(e) {
    const cap = e.target.closest(".ntr-movable .ntr-cap");
    if (!cap || e.button !== 0) return;
    e.preventDefault();
    const box = this.$(".ntr-stage").getBoundingClientRect(), r = cap.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY, dx = sx - (r.left + r.width / 2), dy = sy - (r.top + r.height / 2);
    let moved = false;
    const ctl = new AbortController(), on = { signal: ctl.signal };
    window.addEventListener("pointermove", (m) => {
      if (!moved && Math.hypot(m.clientX - sx, m.clientY - sy) < 4) return;
      moved = true;
      const at = (v, from, size) => Math.round(Math.min(100, Math.max(0, (v - from) / size * 100)) * 10) / 10;
      this.cue.pos = { x: at(m.clientX - dx, box.left, box.width), y: at(m.clientY - dy, box.top, box.height) };
      this.drawStage();
    }, on);
    const end = () => { ctl.abort(); if (moved) this.#touch(); };
    window.addEventListener("pointerup", end, on);
    window.addEventListener("pointercancel", end, on);
  }

  /* ───────────── Вопросы ───────────── */

  #ask(title, value, placeholder) {
    return foundry.applications.api.DialogV2.prompt({
      window: { title }, rejectClose: false,
      content: `<input type="text" name="name" maxlength="40" value="${esc(value)}" placeholder="${esc(placeholder)}" autofocus>`,
      ok: { label: L("Save"), callback: (_e, b) => b.form.elements.name.value.trim() },
    });
  }

  #confirm(text) {
    return askSure({ title: L("Title"), action: L("Delete"), content: esc(text) });
  }
}

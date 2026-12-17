/**
 * Main window: the campaign "Hall of Fame" (ApplicationV2).
 * Глава состоит из сессий; каждую сессию оценивают отдельно, итог главы — среднее сессий.
 * GM sees management controls and vote authors; players see anonymous aggregates
 * and a "Vote" button while a session is open.
 */

import {
  getChapters, getChapter, getSession, getOpenSession, createChapter, editChapter,
  deleteChapter, startSession, closeSession, setChapterStatus, chapterRaws, decryptVotes,
  getMyVote, getCriteria, getDefaultScale, setDefaults, fmtScore, i18n, esc
} from "./store.mjs";
import { chapterStats, checkCriteria, cleanLabel, cleanScale, countByLabel, hasVotes, SCALES } from "./logic.mjs";
import { getKeyString, setKeyString } from "./crypto.mjs";
import { callVote, endVote } from "./socket.mjs";
import { VoteApp } from "./vote-app.mjs";
import { askSure } from "../../scripts/ask-sure.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const { DialogV2 } = foundry.applications.api;

const day = (t) => new Date(t).toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" });
const chapterOf = (target) => target.closest("[data-chapter-id]")?.dataset.chapterId;
const sessionOf = (target) => target.closest("[data-session-id]")?.dataset.sessionId;

export class ManagerApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "session-ratings-manager",
    classes: ["session-ratings", "session-ratings-manager"],
    window: {
      title: "session-ratings.App.Title",
      icon: "fa-solid fa-clapperboard",
      resizable: true
    },
    position: { width: 620, height: 720 },
    actions: {
      newChapter: ManagerApp.#onNew,
      rateSession: ManagerApp.#onRate,
      closeVote: ManagerApp.#onCloseVote,
      finishChapter: ManagerApp.#onFinish,
      reopenChapter: ManagerApp.#onReopen,
      toggleSessions: ManagerApp.#onToggle,
      editChapter: ManagerApp.#onEdit,
      deleteChapter: ManagerApp.#onDelete,
      voters: ManagerApp.#onVoters,
      vote: ManagerApp.#onVote,
      manageKey: ManagerApp.#onManageKey
    }
  };

  static PARTS = {
    body: { template: "modules/burn-cinema/ratings/templates/manager.hbs", scrollable: [".sr-list"] }
  };

  static instance = null;

  /** Завершённые главы, у которых развёрнут список сессий. */
  expanded = new Set();

  static open() {
    if (!ManagerApp.instance) ManagerApp.instance = new ManagerApp();
    ManagerApp.instance.render({ force: true });
    return ManagerApp.instance;
  }

  static refresh() {
    if (ManagerApp.instance?.rendered) ManagerApp.instance.render();
  }

  async _prepareContext() {
    const isGM = game.user.isGM;
    const chapters = getChapters()
      .sort((a, b) => (b.number ?? 0) - (a.number ?? 0))
      .map((ch) => {
        const stats = chapterStats(ch);
        const isDone = ch.status === "done";
        const open = ch.sessions.find((s) => s.status === "open");
        const sessions = [...ch.sessions].sort((a, b) => b.number - a.number).map((s) => ({
          id: s.id,
          label: i18n("App.Session", { n: s.number }),
          date: day(s.createdAt),
          isOpen: s.status === "open",
          count: s.stats?.count ?? 0,
          overall: fmtScore(s.stats?.overall),
          youVoted: !isGM && !!getMyVote(s.id)
        }));
        const times = ch.sessions.map((s) => s.createdAt).sort((a, b) => a - b);
        return {
          id: ch.id,
          number: ch.number,
          title: ch.title,
          poster: ch.poster || "",
          description: ch.description || "",
          isDone,
          hasOpen: !!open,
          openId: open?.id ?? "",
          scale: ch.scale,
          overall: fmtScore(stats.overall),
          hasScore: stats.overall != null,
          summary: isDone
            ? [i18n("Card.Sessions", { n: ch.sessions.length }), times.length ? `${day(times[0])} – ${day(times.at(-1))}` : ""].filter(Boolean).join(" · ")
            : ch.sessions.length ? i18n("App.ChapterAvg", { n: stats.sessions }) : "",
          sessions,
          noSessions: !sessions.length,
          showSessions: !isDone || this.expanded.has(ch.id),
          canFinish: !isDone && (stats.sessions > 0 || !!open),
          criteria: (isDone && !this.expanded.has(ch.id)) ? [] : ch.criteria.map((label) => {
            const v = stats.perCriterion?.[label];
            return { label, value: fmtScore(v), pct: v == null ? 0 : Math.round((v / ch.scale) * 100) };
          })
        };
      });
    return { isGM, chapters, empty: chapters.length === 0 };
  }

  /* --------------------------------------------------------------- actions -- */

  static async #onNew() {
    const data = await promptChapter();
    if (!data) return;
    await createChapter({ title: data.title, poster: data.poster, description: data.description, criteria: data.criteria, scale: data.scale });
    if (data.setDefault) await setDefaults(data.criteria, data.scale);
  }

  static async #onEdit(event, target) {
    const id = chapterOf(target);
    const ch = getChapter(id);
    if (!ch) return;
    const raws = await chapterRaws(id); // null — голоса есть, а ключа нет
    const data = await promptChapter(ch, raws);
    if (!data) return;
    const patch = {
      title: data.title.trim() || i18n("Chapter.Untitled", { n: ch.number }),
      poster: data.poster,
      description: data.description
    };
    if (raws !== null) Object.assign(patch, { criteria: data.criteria, scale: data.scale });
    const ok = await editChapter(id, patch, raws === null ? null : data.map);
    if (ok === false) return void ui.notifications?.error(i18n("Key.CannotDecrypt"));
    if (!ok) return; // главу удалили, пока была открыта форма
    if (data.setDefault) await setDefaults(data.criteria, data.scale);
  }

  static async #onDelete(event, target) {
    const id = chapterOf(target);
    const ch = getChapter(id);
    if (!ch) return;
    const ok = await askSure({ title: i18n("Confirm.DeleteTitle"), content: i18n("Confirm.DeleteBody", { title: esc(ch.title) }) });
    if (!ok) return;
    await deleteChapter(id);
    for (const s of ch.sessions) if (s.status === "open") endVote(s.id);
  }

  /** Новая сессия главы и сразу голосование. Открытой бывает одна сессия на весь мир. */
  static async #onRate(event, target) {
    const id = chapterOf(target);
    await once(async () => {
      const ch = getChapter(id);
      if (!ch || ch.status === "done" || ch.sessions.some((s) => s.status === "open")) return;
      const open = getOpenSession();
      if (open) await closeVoting(open.session.id); // прежняя закрывается как обычно, с итогами
      const sid = await startSession(id);
      if (!sid) return;
      callVote(sid); // players get the dialog
      ui.notifications?.info(i18n("Notify.VotingOpen"));
    });
  }

  static async #onCloseVote(event, target) {
    const sid = sessionOf(target);
    await once(() => closeVoting(sid));
  }

  static async #onFinish(event, target) {
    const id = chapterOf(target);
    const ch = getChapter(id);
    if (!ch || ch.status === "done") return;
    const ok = await askSure({
      title: i18n("Confirm.FinishTitle"),
      content: i18n("Confirm.FinishBody", { title: esc(ch.title) }),
      icon: "fa-solid fa-flag-checkered"
    });
    // Два окна вопроса от двойного щелчка: итог подводится один раз.
    if (!ok || finishing.has(id) || getChapter(id)?.status !== "active") return;
    finishing.add(id);
    try {
      for (const s of getChapter(id)?.sessions ?? []) if (s.status === "open") await closeVoting(s.id);
      // Открытая сессия без голосов при закрытии уходит — подводить может быть нечего.
      if (!chapterStats(getChapter(id)).sessions) return void ui.notifications?.warn(i18n("Notify.NothingToSum"));
      await setChapterStatus(id, "done");
      await postChapterCard(getChapter(id));
    } finally {
      finishing.delete(id);
    }
  }

  static async #onReopen(event, target) {
    const id = chapterOf(target);
    await once(() => setChapterStatus(id, "active"));
  }

  static #onToggle(event, target) {
    const id = chapterOf(target);
    if (this.expanded.has(id)) this.expanded.delete(id);
    else this.expanded.add(id);
    this.render();
  }

  static #onVote(event, target) {
    const sid = sessionOf(target);
    if (sid) VoteApp.open(sid);
  }

  static async #onVoters(event, target) {
    const hit = getSession(sessionOf(target));
    if (!hit) return;
    const raw = await decryptVotes(hit.session); // null if key missing/foreign
    renderVotersDialog(hit.chapter, hit.session, raw);
  }

  static async #onManageKey() {
    manageKeyDialog();
  }
}

const finishing = new Set();
let busy = false;
/** Двойной щелчок: кнопки «открыть» и «закрыть» меняются местами, второй попал бы в соседнюю. */
async function once(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); } finally { setTimeout(() => { busy = false; }, 500); }
}

async function closeVoting(sid) {
  const hit = await closeSession(sid);
  endVote(sid);
  if (!hit) return;
  if (hit.session.stats?.count) await postSessionCard(hit.chapter, hit.session);
  else ui.notifications?.info(i18n("Notify.SessionEmpty"));
}

/* -------------------------------------------------------- create/edit form -- */

/**
 * Форма главы. `raws`: [] — голосов нет, массив расшифрованных сессий — есть,
 * null — есть, но ключа нет (критерии и шкала тогда не меняются).
 * → { title, poster, description, criteria, scale, map, setDefault } или null
 */
async function promptChapter(existing = null, raws = []) {
  const locked = raws === null;
  const counts = locked ? {} : countByLabel(raws);
  const scaleLocked = locked || (existing ? hasVotes(existing) : false);
  let state = {
    title: existing?.title ?? "",
    poster: existing?.poster ?? "",
    description: existing?.description ?? "",
    scale: existing?.scale ?? getDefaultScale(),
    setDefault: false,
    rows: (existing?.criteria ?? getCriteria()).map((l) => ({ orig: existing ? l : "", label: l, removed: false }))
  };
  for (;;) {
    const got = await chapterDialog(existing, state, { locked, counts, scaleLocked });
    if (!got) return null;
    state = got;
    const live = state.rows.filter((r) => !r.removed);
    const { list, dup } = checkCriteria(live.map((r) => r.label));
    if (!locked && dup) { ui.notifications?.warn(i18n("Form.CriteriaDup", { name: dup })); continue; }
    if (!locked && !list.length) { ui.notifications?.warn(i18n("Form.CriteriaEmpty")); continue; }
    const map = {};
    for (const r of state.rows) if (r.orig) map[r.orig] = r.removed ? null : cleanLabel(r.label);
    return {
      title: state.title, poster: state.poster, description: state.description,
      criteria: list, scale: scaleLocked ? existing.scale : cleanScale(state.scale),
      map, setDefault: !locked && state.setDefault
    };
  }
}

function rowHtml(r, counts, locked) {
  const n = r.orig ? counts[r.orig] ?? 0 : 0;
  const drop = r.removed && n ? `<span class="sr-crit-drop">${i18n("Form.CriteriaDrops", { n })}</span>` : "";
  const btn = r.removed
    ? `<button type="button" class="sr-crit-x" title="${i18n("Form.CriteriaRestore")}"><i class="fa-solid fa-rotate-left"></i></button>`
    : `<button type="button" class="sr-crit-x" title="${i18n("Form.CriteriaRemove")}"><i class="fa-solid fa-xmark"></i></button>`;
  if (locked) return `<li class="sr-crit-item"><span class="sr-crit-fixed">${esc(r.label)}</span></li>`;
  return `<li class="sr-crit-item${r.removed ? " removed" : ""}" data-orig="${esc(r.orig)}">
      <i class="fa-solid fa-grip-vertical sr-crit-grip"></i>
      <input type="text" class="sr-crit-name-in" value="${esc(r.label)}" maxlength="40" ${r.removed ? "readonly" : ""} />
      ${btn}${drop}
    </li>`;
}

async function chapterDialog(existing, state, { locked, counts, scaleLocked }) {
  const voted = Object.values(counts).some(Boolean);
  const scaleOpts = SCALES.map((n) =>
    `<option value="${n}" ${n === state.scale ? "selected" : ""}>${i18n("Form.ScaleN", { n })}</option>`).join("");
  const content = `
    <div class="sr-form">
      <div class="form-group">
        <label>${i18n("Form.Title")}</label>
        <input type="text" name="title" value="${esc(state.title)}" autofocus />
      </div>
      <div class="form-group">
        <label>${i18n("Form.Poster")}</label>
        <div class="sr-file-row">
          <input type="text" name="poster" value="${esc(state.poster)}" placeholder="${i18n("Form.PosterHint")}" />
          <button type="button" class="sr-file-pick" title="${i18n("Form.Browse")}"><i class="fa-solid fa-file-image"></i></button>
        </div>
      </div>
      <div class="form-group">
        <label class="sr-crit-head"><span>${i18n("Form.Criteria")}</span>${voted ? `<span class="sr-note">${i18n("Form.CriteriaKept")}</span>` : ""}</label>
        <ol class="sr-crit-edit">${state.rows.map((r) => rowHtml(r, counts, locked)).join("")}</ol>
        ${locked ? `<p class="sr-note warn">${i18n("Form.CriteriaLocked")}</p>` : `
        <div class="sr-crit-add">
          <input type="text" name="newCrit" maxlength="40" placeholder="${i18n("Form.CriteriaNew")}" />
          <button type="button" class="sr-crit-addbtn"><i class="fa-solid fa-plus"></i> ${i18n("Form.CriteriaAdd")}</button>
        </div>`}
      </div>
      <div class="form-group">
        <label>${i18n("Form.Scale")}</label>
        <select name="scale" ${scaleLocked ? "disabled" : ""}>${scaleOpts}</select>
        ${scaleLocked && !locked ? `<p class="sr-note">${i18n("Form.ScaleLocked")}</p>` : ""}
      </div>
      ${locked ? "" : `
      <div class="sr-defaults">
        <label><input type="checkbox" name="setDefault" ${state.setDefault ? "checked" : ""} /> ${i18n("Form.SetDefault")}</label>
        <button type="button" class="sr-use-default"><i class="fa-solid fa-rotate"></i> ${i18n("Form.UseDefault")}</button>
      </div>`}
      <div class="form-group">
        <label>${i18n("Form.Description")}</label>
        <textarea name="description" rows="3">${esc(state.description)}</textarea>
      </div>
    </div>`;

  const read = (form) => ({
    title: form.elements.title.value,
    poster: form.elements.poster.value,
    description: form.elements.description.value,
    scale: Number(form.elements.scale.value),
    setDefault: !!form.elements.setDefault?.checked,
    rows: locked ? state.rows : [...form.querySelectorAll(".sr-crit-item")].map((li) => ({
      orig: li.dataset.orig ?? "",
      label: li.querySelector("input").value,
      removed: li.classList.contains("removed")
    }))
  });

  const result = await DialogV2.wait({
    window: { title: existing ? i18n("Form.EditTitle") : i18n("Form.NewTitle"), icon: "fa-solid fa-clapperboard" },
    position: { width: 480 },
    content,
    buttons: [
      {
        action: "save",
        label: i18n("Form.Save"),
        icon: "fa-solid fa-check",
        default: true,
        callback: (event, button) => read(button.form)
      },
      { action: "cancel", label: i18n("Form.Cancel"), icon: "fa-solid fa-xmark" }
    ],
    render: (event, dialog) => wireForm(dialog.element ?? dialog, counts, locked),
    rejectClose: false
  });
  return result && result !== "cancel" ? result : null;
}

/** Кнопки формы: файл постера, добавить/удалить/вернуть критерий, перетаскивание, набор по умолчанию. */
function wireForm(el, counts, locked) {
  const poster = el.querySelector("input[name='poster']");
  el.querySelector(".sr-file-pick")?.addEventListener("click", () => {
    new foundry.applications.apps.FilePicker.implementation({
      type: "image",
      current: poster.value,
      callback: (path) => { poster.value = path; }
    }).render(true);
  });
  if (locked) return;
  const list = el.querySelector(".sr-crit-edit");
  const make = (r) => {
    const t = document.createElement("template");
    t.innerHTML = rowHtml(r, counts, false).trim();
    return t.content.firstElementChild;
  };
  const rowOf = (li) => ({ orig: li.dataset.orig ?? "", label: li.querySelector("input").value, removed: li.classList.contains("removed") });

  list.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".sr-crit-x");
    if (!btn) return;
    const li = btn.closest(".sr-crit-item");
    const r = rowOf(li);
    if (!r.orig) return void li.remove(); // новый — просто убрать
    li.replaceWith(make({ ...r, removed: !r.removed }));
  });

  const input = el.querySelector("input[name='newCrit']");
  const add = () => {
    const label = cleanLabel(input.value);
    if (!label) return;
    list.append(make({ orig: "", label, removed: false }));
    input.value = "";
    input.focus();
  };
  el.querySelector(".sr-crit-addbtn")?.addEventListener("click", add);
  // Enter в поле нового критерия добавляет его, а не сохраняет форму.
  input?.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    ev.stopPropagation();
    add();
  });

  el.querySelector(".sr-use-default")?.addEventListener("click", () => {
    const want = getCriteria();
    const lower = want.map((l) => l.toLowerCase());
    const rows = [...list.children].map(rowOf).filter((r) => r.orig); // новые без голосов — выкинуть
    const keep = new Map(rows.map((r) => [cleanLabel(r.orig).toLowerCase(), r]));
    const next = want.map((l) => {
      const r = keep.get(l.toLowerCase());
      return r ? { orig: r.orig, label: l, removed: false } : { orig: "", label: l, removed: false };
    });
    for (const r of rows) if (!lower.includes(cleanLabel(r.orig).toLowerCase())) next.push({ ...r, label: r.orig, removed: true });
    list.replaceChildren(...next.map(make));
    const scale = el.querySelector("select[name='scale']");
    if (scale && !scale.disabled) scale.value = String(getDefaultScale());
  });

  // Порядок — перетаскиванием за ручку. Вся строка перетаскиваемой не бывает:
  // иначе текст в поле мышью не выделить.
  let dragged = null;
  const undrag = () => { for (const li of list.children) li.draggable = false; };
  list.addEventListener("pointerdown", (ev) => {
    const li = ev.target.closest(".sr-crit-grip")?.closest(".sr-crit-item");
    if (!li) return;
    li.draggable = true;
    // Кнопку могут отпустить и вне списка.
    window.addEventListener("pointerup", undrag, { once: true });
  });
  list.addEventListener("dragstart", (ev) => {
    const li = ev.target.closest?.(".sr-crit-item");
    if (!li?.draggable) return;
    dragged = li;
    dragged.classList.add("dragging");
    ev.dataTransfer.effectAllowed = "move";
  });
  list.addEventListener("dragover", (ev) => {
    if (!dragged) return;
    ev.preventDefault();
    const over = ev.target.closest(".sr-crit-item");
    if (!over || over === dragged) return;
    const box = over.getBoundingClientRect();
    over.parentNode.insertBefore(dragged, ev.clientY < box.top + box.height / 2 ? over : over.nextSibling);
  });
  list.addEventListener("dragend", () => {
    dragged?.classList.remove("dragging");
    dragged = null;
    undrag();
  });
}

/* --------------------------------------------------------- GM voter detail -- */

function renderVotersDialog(chapter, session, raw) {
  const title = i18n("Voters.Title", { title: `${chapter.title} · ${i18n("App.Session", { n: session.number })}` });
  // raw === null → the encrypted votes couldn't be decrypted on this machine.
  if (raw === null) {
    new DialogV2({
      window: { title, icon: "fa-solid fa-lock" },
      position: { width: 460 },
      content: `<p class="sr-empty">${i18n("Key.CannotDecrypt")}</p>`,
      buttons: [{ action: "ok", label: i18n("Form.Close"), default: true }]
    }).render(true);
    return;
  }
  const rows = Object.entries(raw ?? {}).map(([userId, vote]) => {
    const user = game.users.get(userId);
    const cells = chapter.criteria.map((l) => `<td>${vote.scores?.[l] ?? "—"}</td>`).join("");
    return `<tr>
      <td class="sr-voter"><span class="sr-dot" style="background:${user?.color ?? "#888"}"></span>${esc(user?.name ?? userId)}</td>
      ${cells}
      <td class="sr-voter-overall">${fmtScore(vote.overall)}</td>
    </tr>`;
  });
  const head = chapter.criteria.map((l) => `<th>${esc(l)}</th>`).join("");
  const body = rows.length ? rows.join("") : `<tr><td colspan="99" class="sr-empty">${i18n("Voters.None")}</td></tr>`;
  new DialogV2({
    window: { title, icon: "fa-solid fa-users" },
    position: { width: 480 },
    content: `
    <table class="sr-voters-table">
      <thead><tr><th>${i18n("Voters.Player")}</th>${head}<th>${i18n("Voters.Overall")}</th></tr></thead>
      <tbody>${body}</tbody>
    </table>`,
    buttons: [{ action: "ok", label: i18n("Form.Close"), default: true }]
  }).render(true);
}

/* --------------------------------------------------------- key management -- */

function manageKeyDialog() {
  const key = getKeyString();
  const content = `
    <div class="sr-form">
      <p class="sr-key-note">${i18n("Key.Note")}</p>
      <div class="form-group">
        <label>${i18n("Key.Current")}</label>
        <textarea class="sr-key-field" rows="2" readonly>${esc(key || i18n("Key.NoneYet"))}</textarea>
      </div>
      <div class="form-group">
        <label>${i18n("Key.Import")}</label>
        <input type="text" name="import" placeholder="${i18n("Key.ImportHint")}" />
      </div>
      <p class="sr-key-warn"><i class="fa-solid fa-triangle-exclamation"></i> ${i18n("Key.Warn")}</p>
    </div>`;
  new DialogV2({
    window: { title: i18n("Key.Title"), icon: "fa-solid fa-key" },
    position: { width: 520 },
    content,
    buttons: [
      {
        action: "import",
        label: i18n("Key.DoImport"),
        icon: "fa-solid fa-file-import",
        callback: async (event, button) => {
          const val = button.form.elements.import.value.trim();
          if (!val) return;
          try {
            await setKeyString(val);
            ui.notifications?.info(i18n("Key.Imported"));
          } catch {
            ui.notifications?.error(i18n("Key.Bad"));
          }
        }
      },
      { action: "close", label: i18n("Form.Close"), default: true }
    ]
  }).render(true);
}

/* ------------------------------------------------------------- chat result -- */

function resultCard({ header, title, overall, scale, line, criteria, per }) {
  const crit = criteria.map((l) => `<li>${esc(l)}: <strong>${fmtScore(per?.[l])}</strong></li>`).join("");
  const content = `
    <div class="session-ratings-card">
      <h3><i class="fa-solid fa-clapperboard"></i> ${header}</h3>
      <div class="sr-card-title">${esc(title)}</div>
      <div class="sr-card-score">${fmtScore(overall)}<span>/ ${scale}</span> ⭐</div>
      <div class="sr-card-votes">${line}</div>
      <ul class="sr-card-crit">${crit}</ul>
    </div>`;
  return ChatMessage.create({ content, speaker: { alias: i18n("App.Title") } });
}

function postSessionCard(chapter, session) {
  return resultCard({
    header: i18n("Card.SessionHeader", { n: chapter.number, s: session.number }),
    title: chapter.title,
    overall: session.stats.overall,
    scale: chapter.scale,
    line: i18n("Card.Votes", { n: session.stats.count }),
    criteria: chapter.criteria,
    per: session.stats.perCriterion
  });
}

function postChapterCard(chapter) {
  if (!chapter) return;
  const stats = chapterStats(chapter);
  return resultCard({
    header: i18n("Card.ChapterHeader", { n: chapter.number }),
    title: chapter.title,
    overall: stats.overall,
    scale: chapter.scale,
    line: i18n("Card.Sessions", { n: stats.sessions }),
    criteria: chapter.criteria,
    per: stats.perCriterion
  });
}

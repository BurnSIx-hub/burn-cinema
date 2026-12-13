/** 🔥 Осмотр — содержимое пергаментной плашки. Общее для карты и окна Мастера. */

import { ACT, OUTCOME } from "./logic.mjs";

const L = (k) => game.i18n.localize(`BURNINSPECT.${k}`);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

export function skillLabel(key) {
  const v = globalThis.CONFIG?.DND5E?.skills?.[key];
  return v ? game.i18n.localize(v.label) : key;
}

/** Как проверка зовётся в плашке: навык или «Прислушаться». */
export const checkLabel = (c) => (c.act === ACT.LISTEN ? L("Listen") : skillLabel(c.skill));

export async function enrich(html) {
  try {
    return await foundry.applications.ux.TextEditor.implementation.enrichHTML(html ?? "", { secrets: game.user.isGM });
  } catch {
    return html ?? "";
  }
}

/**
 * Нераскрытые блоки «Секрет» игроку не уходят: в чате ядро показало бы их
 * владельцу токена, от чьего имени сообщение.
 */
export function withoutSecrets(html) {
  if (!html.includes("secret")) return html;
  const d = document.createElement("div");
  d.innerHTML = html;
  d.querySelectorAll("section.secret:not(.revealed)").forEach((s) => s.remove());
  return d.innerHTML;
}

/**
 * Части и кнопки из composeView — в поля пакета. Одна проверка без «Видно сразу»
 * выглядит как раньше: текст и подпись внизу.
 */
export function viewData({ parts, pending }) {
  const line = (p) => `${checkLabel(p.check)} · ${p.outcome === OUTCOME.SUCCESS ? L("Success") : L("Failure")}`;
  const only = parts.length === 1 && !pending.length ? parts[0] : null;
  return {
    parts: parts.map((p) => {
      const html = withoutSecrets(p.html) || L("DefaultFail");
      return !p.check || p === only ? { id: p.id, cls: "bip-text", html }
        : { id: p.id, cls: p.outcome === OUTCOME.FAIL ? "bip-got no" : "bip-got", head: line(p), html };
    }),
    foot: only?.check ? line(only) : "",
    outcome: only?.outcome ?? OUTCOME.PLAIN,
    acts: pending.map((c) => ({ id: c.id, act: c.act, label: checkLabel(c) }))
  };
}

const RAW = new Set(["bip-notice", "bip-gm-check", "bip-gm-label"]);

/** Внутренность плашки по пакету показа. */
export async function plaqueHtml(data) {
  const body = [];
  if (data.title) body.push(`<div class="bip-title">${esc(data.title)}</div>`);
  for (const p of data.parts ?? []) {
    const html = RAW.has(p.cls) ? p.html : await enrich(p.html);
    body.push(`<div class="${esc(p.cls)}">${p.head ? `<small>${esc(p.head)}</small>` : ""}${html}</div>`);
  }
  if (data.foot) body.push(`<div class="bip-foot">${esc(data.foot)}</div>`);
  if (data.acts?.length) {
    body.push(`<div class="bip-acts">${data.acts.map((a) => `<button type="button" data-check="${esc(a.id)}"><i class="fa-solid ${a.act === ACT.LISTEN ? "fa-ear-listen" : "fa-dice-d20"}" inert></i>${esc(a.label)}</button>`).join("")}</div>`);
  }
  if (data.gm) {
    body.push(`<div class="bip-gm-actions">
      <button type="button" data-act="all"><i class="fa-solid fa-users" inert></i> ${L("ShowAll")}</button>
      <button type="button" data-act="edit"><i class="fa-solid fa-pen" inert></i> ${L("Edit")}</button>
    </div>`);
  }
  return `<button type="button" class="bip-close" aria-label="${L("Close")}">×</button>
    <div class="bip-body">${body.join("")}</div><div class="bip-tail"></div>`;
}

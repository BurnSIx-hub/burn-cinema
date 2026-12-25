/** Реакции зала: пульт Мастера. Табло горит, пока реакция звучит. */

import { REACTIONS } from "./logic.mjs";
import { getReady, playingIds, react, silence } from "./live.mjs";

const L = (k) => game.i18n.localize(`BURNAUDIENCE.${k}`);
const esc = (s) => foundry.utils.escapeHTML(String(s));

export class AudienceApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "burn-audience-app",
    classes: ["bau-win"],
    window: { title: "BURNAUDIENCE.Title", icon: "fa-solid fa-hands-clapping" },
    position: { width: 602, height: "auto" },
  };

  async _renderHTML() {
    const sign = (id, icon, cls = "") => `<button type="button" class="bau-sign ${cls}" data-react="${id}">
      <span class="bau-face"><i class="fa-solid fa-${icon}" inert></i><span class="bau-name">${esc(L(`Signs.${id}`))}</span></span></button>`;
    const el = document.createElement("div");
    el.className = "bau-console";
    el.innerHTML = `<div class="bau-signs">${REACTIONS.map((r) => sign(r.id, r.icon)).join("")}${sign("stop", "volume-xmark", "bau-stop")}</div>
      <label class="bau-volume"><i class="fa-solid fa-volume-high" inert></i><span>${esc(L("Volume"))}</span>
        <input type="range" min="0" max="1" step="0.05" value="${game.settings.get("burn-cinema", "audienceVolume")}"></label>`;
    return el;
  }

  _replaceHTML(result, content) {
    if (!content.querySelector(".bau-console")) content.replaceChildren(result); // повторный render — только поднять окно
  }

  _onFirstRender() {
    const el = this.element;
    el.addEventListener("click", (e) => {
      const sign = e.target.closest("[data-react]"), id = sign?.dataset.react;
      if (id === "stop") silence(); else if (id) react(id);
      if (e.detail) sign?.blur(); // нажали мышью: пробел дальше — пауза игры, а не та же реакция
    });
    const volume = el.querySelector(".bau-volume input");
    volume.addEventListener("input", () => game.settings.set("burn-cinema", "audienceVolume", Number(volume.value)));
    volume.addEventListener("pointerup", () => volume.blur()); // пока фокус в поле, клавиши Foundry молчат
    this.drawLit();
    getReady();
  }

  drawLit() {
    const on = playingIds();
    this.element?.querySelectorAll("[data-react]").forEach((b) => b.classList.toggle("bau-lit", on.has(b.dataset.react)));
  }
}

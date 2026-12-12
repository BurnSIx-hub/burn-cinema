/**
 * 🔥 Добыча — выбор вида окна игроком.
 *
 * Спрашиваем один раз, при первом входе в мир. Выбор хранится у пользователя
 * (scope user): он свой в каждом мире и переживает смену браузера.
 */

import { MODULE_ID } from "./logic.mjs";
import { LOOKS, body, currentLook, redrawPanel } from "./panel.mjs";

const { ApplicationV2 } = foundry.applications.api;
const KEY = "lootLook";
const ID = "burn-loot-looks";
const L = (k) => game.i18n.localize(`BURNLOOT.${k}`);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

/** Образец для карточек: те же вещи в трёх видах. */
const demo = () => ({
  name: L("LookDemo.body"), coins: 47, den: "gp", split: true, harvest: false, check: { skill: "prc", tried: false },
  items: [
    { id: "a", img: "icons/weapons/daggers/dagger-jeweled-purple.webp", name: L("LookDemo.sword"), kind: L("LookDemo.weapon"), sub: L("LookDemo.rare"), rarity: "rare", qty: 1 },
    { id: "b", img: "icons/consumables/potions/bottle-round-corked-red.webp", name: L("LookDemo.potion"), kind: L("LookDemo.potionKind"), sub: "", rarity: "common", qty: 2 },
    { id: "c", img: "icons/sundries/documents/document-torn-diagram-tan.webp", name: L("LookDemo.letter"), sub: L("Clue"), clue: true, qty: 1 }
  ]
});

class LootLooks extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: ID, classes: ["burn-loot-manager", "burn-loot-looks"],
    window: { title: "BURNLOOT.HudTip", icon: "fa-solid fa-sack", resizable: true },
    position: { width: 1120, height: "auto" }
  };

  async _renderHTML() {
    const now = game.settings.get(MODULE_ID, KEY);
    const v = demo();
    // Карточка не button: внутри образца свои кнопки, вложенные браузер разорвёт.
    return `<h2>${esc(L("LooksHead"))}</h2><div class="bll-cards">${LOOKS.map((k) => `
      <div class="bll-card ${k === now ? "on" : ""}" data-look="${k}">
        <div class="bll-view" inert aria-hidden="true"><div class="burn-loot-panel look-${k} open bll-demo">${body(v, k, "icons/environment/people/infantry-armored.webp")}</div></div>
        <div class="bll-name">${esc(L(`Look.${k}`))}</div>
        <button type="button" class="blp-btn ${k === now ? "" : "go"}">${esc(L(k === now ? "LookNow" : "LookPick"))}</button>
      </div>`).join("")}</div><p class="bll-note">${esc(L("LooksNote"))}</p>`;
  }

  _replaceHTML(html, content) {
    content.innerHTML = html;
  }

  _onFirstRender() {
    this.element.querySelector(".window-content").addEventListener("click", async (ev) => {
      const look = ev.target.closest("[data-look]")?.dataset.look;
      if (!look) return;
      await game.settings.set(MODULE_ID, KEY, look);
      this.close();
    });
  }

  /** Закрыл, не выбрав: остаётся кожа, второй раз не спрашиваем. */
  _onClose() {
    if (!game.settings.get(MODULE_ID, KEY)) game.settings.set(MODULE_ID, KEY, currentLook());
  }
}

export function openLooks() {
  const app = foundry.applications.instances.get(ID) ?? new LootLooks();
  app.render({ force: true });
  return app;
}

export function askLook() {
  if (!game.settings.get(MODULE_ID, KEY)) openLooks();
}

export function registerLook() {
  game.settings.register(MODULE_ID, KEY, {
    scope: "user", config: false, type: String, default: "", onChange: () => redrawPanel()
  });
  game.settings.registerMenu(MODULE_ID, "lootLooks", {
    name: "BURNLOOT.Settings.Looks.Name", label: "BURNLOOT.Settings.Looks.Label", hint: "BURNLOOT.Settings.Looks.Hint",
    icon: "fa-solid fa-sack", type: LootLooks, restricted: false
  });
}

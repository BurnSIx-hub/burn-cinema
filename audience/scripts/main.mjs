/** Реакции зала: аплодисменты, смех и свист за кадром. Записи и правила — logic.mjs, звук — live.mjs, пульт — window.mjs. */

import { REACTIONS } from "./logic.mjs";
import { getReady, inUse, listen, onPlayingChange, react, silence } from "./live.mjs";
import { AudienceApp } from "./window.mjs";

let app = null;
function openApp() {
  if (!game.user.isGM) return;
  (app ??= new AudienceApp()).render({ force: true });
}

Hooks.once("init", () => {
  game.settings.register("burn-cinema", "audienceVolume", { scope: "client", config: false, type: Number, default: 0.8 });
});

// Названия клавиш собираются из надписей на табло, а переводы к init ещё не загружены
Hooks.once("i18nInit", () => {
  const key = (id, run) => game.keybindings.register("burn-cinema", `audience-${id}`, {
    name: game.i18n.format("BURNAUDIENCE.Key", { name: game.i18n.localize(`BURNAUDIENCE.Signs.${id}`) }),
    editable: [], restricted: true, onDown: () => { run(); return true; },
  });
  for (const { id } of REACTIONS) key(id, () => react(id));
  key("stop", silence);
});

Hooks.once("setup", listen);

Hooks.once("ready", () => {
  (game.burnCinema ??= {}).openAudience = openApp; // картотека Cinema (scripts/catalog.js)
  if (!game.user.isGM) return;
  onPlayingChange(() => app?.drawLit());
  Hooks.on("userConnected", (user, connected) => { if (connected && inUse()) getReady(user.id); });
});

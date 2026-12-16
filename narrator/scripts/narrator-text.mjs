/** Нарратор: надписи на экранах игроков. Показ — live.mjs, вид надписей — screen.mjs, окно ГМа — window.mjs. */

import { pickCue } from "./logic.mjs";
import { clearScreens, listen, onLiveChange, onReadyChange, sayHello, sendScriptCue } from "./live.mjs";
import * as store from "./store.mjs";
import { NarratorApp } from "./window.mjs";

// Окно одно на сеанс: закрыли или заслонили — набранный текст на месте.
let app = null;
function openApp() {
  if (!game.user.isGM) return;
  (app ??= new NarratorApp()).render({ force: true });
}

/** Горячая клавиша: следующая надпись сценария, даже если окно закрыто. */
async function showNext() {
  if (app?.rendered) return app.sendNext();
  try { await store.load(); } catch (e) {
    console.error("burn-cinema | нарратор: сценарии не прочитаны", e);
    ui.notifications.error(game.i18n.localize("NARRATOR.LoadFailed"));
    return;
  }
  const memo = store.readMemo();
  const script = store.data.scripts.find((s) => s.id === memo.script) ?? store.data.scripts[0];
  const cue = script && pickCue(script.cues, app ? app.cueId : memo.cue);
  if (!cue) { ui.notifications.info(game.i18n.localize("NARRATOR.ScriptOver")); return; }
  const next = sendScriptCue(script.id, cue);
  store.writeMemo({ ...memo, script: script.id, cue: next });
  if (app) app.cueId = next;
}

Hooks.once("init", () => {
  const key = (name, run) => game.keybindings.register("burn-cinema", name, {
    name: `NARRATOR.Keys.${name}`, hint: `NARRATOR.Keys.${name}Hint`, editable: [], restricted: true,
    onDown: () => { run(); return true; },
  });
  key("narratorNext", showNext);
  key("narratorHide", clearScreens);
});

Hooks.once("setup", () => listen(() => store.load(true).then(
  () => app?.storeChanged(),
  (e) => console.error("burn-cinema | нарратор: сценарии не прочитаны", e),
)));

Hooks.once("ready", () => {
  (game.burnCinema ??= {}).openNarrator = () => openApp(); // картотека Cinema (scripts/catalog.js)
  if (!game.user.isGM) { sayHello(); return; }
  onLiveChange(() => app?.drawLive());
  onReadyChange(foundry.utils.debounce(() => app?.drawReady(), 150));
  Hooks.on("userConnected", () => app?.drawTargets());
  Hooks.on("canvasReady", () => app?.snapMap());
});

Hooks.on("getSceneControlButtons", (controls) => {
  if (game.modules.get("burnhub")?.active) return; // с BurnHub кнопка в папке 🔥 Burn
  if (!game.user.isGM) return;
  if (controls.tokens?.tools) controls.tokens.tools["narrator-text"] = {
    name: "narrator-text", title: "NARRATOR.Title", icon: "fas fa-scroll", visible: true, order: 999, button: true, onChange: openApp,
  };
});

/** Module entry: settings, scene control button, socket wiring, public API. */

import { MODULE_ID, SETTING_CHAPTERS, SETTING_CRITERIA, SETTING_SCALE, SETTING_MYVOTES, migrateLegacy, getOpenSession, getMyVote, i18n } from "./store.mjs";
import { SCALES, DEFAULT_SCALE } from "./logic.mjs";
import { SECRET_SETTING } from "./crypto.mjs";
import { ManagerApp } from "./manager-app.mjs";
import { openVoteDialog, closeVoteDialog, refreshVoteDialog } from "./vote-app.mjs";
import { wireSocket } from "./socket.mjs";

// i18nInit (not init): translations are loaded here, so setting labels resolve.
Hooks.once("i18nInit", () => {
  game.settings.register(MODULE_ID, SETTING_CHAPTERS, {
    scope: "world",
    config: false,
    type: Array,
    default: []
  });

  game.settings.register(MODULE_ID, SETTING_CRITERIA, {
    name: i18n("Settings.Criteria.Name"),
    hint: i18n("Settings.Criteria.Hint"),
    scope: "world",
    config: true,
    type: String,
    default: i18n("Defaults.Criteria")
  });

  game.settings.register(MODULE_ID, SETTING_SCALE, {
    name: i18n("Settings.Scale.Name"),
    hint: i18n("Settings.Scale.Hint"),
    scope: "world",
    config: true,
    type: Number,
    choices: Object.fromEntries(SCALES.map((n) => [n, i18n("Form.ScaleN", { n })])),
    default: DEFAULT_SCALE
  });

  // AES key for encrypting raw votes — client scope: stays in the GM's browser,
  // never synced to other clients.
  game.settings.register(MODULE_ID, SECRET_SETTING, {
    scope: "client",
    config: false,
    type: String,
    default: ""
  });

  // This browser's own submitted votes (private mirror for edit / "you voted").
  game.settings.register(MODULE_ID, SETTING_MYVOTES, {
    scope: "client",
    config: false,
    type: Object,
    default: {}
  });
});

Hooks.on("getSceneControlButtons", (controls) => {
  if (game.modules.get("burnhub")?.active) return; // с BurnHub кнопка в папке 🔥 Burn; без него — своя (видна всем)
  // Visible to everyone: GM manages, players open results / vote.
  const tool = {
    name: MODULE_ID,
    title: `${MODULE_ID}.Controls.Open`,
    icon: "fa-solid fa-clapperboard",
    button: true,
    order: 100,
    onChange: () => ManagerApp.open()
  };
  const control = controls.notes ?? controls.tokens;
  if (control?.tools) control.tools[tool.name] = tool;
});

// Запись глав приходит всем клиентам — по ней и обновляется открытое окно.
for (const hook of ["createSetting", "updateSetting"]) Hooks.on(hook, (setting) => {
  if (setting?.key !== `${MODULE_ID}.${SETTING_CHAPTERS}`) return;
  ManagerApp.refresh();
  refreshVoteDialog();
});

Hooks.once("setup", () => wireSocket({ open: openVoteDialog, close: closeVoteDialog }));

Hooks.once("ready", async () => {
  (game.burnCinema ??= {}).openRatings = () => ManagerApp.open(); // для картотеки Cinema (scripts/catalog.js)

  // Зашёл или перезагрузился, когда голосование уже идёт: команда открыть окно прошла без него.
  if (!game.user.isGM) {
    const open = getOpenSession();
    if (open && !getMyVote(open.session.id)) openVoteDialog(open.session.id);
  }

  // Главы-одиночки → главы с сессиями; открытые голоса 0.1.x — в шифр.
  if (game.user.isGM) {
    try {
      await migrateLegacy();
    } catch (err) {
      console.error(`${MODULE_ID} | migration failed`, err);
    }
  }
});

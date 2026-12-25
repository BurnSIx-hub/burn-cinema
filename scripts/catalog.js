/**
 * 🔥 Cinema — картотека «киностудии» ГМа.
 * Контейнер объединяет бывшие модули: casting-call (casting/),
 * narrator-text (narrator/), epic-loading-screens (els/),
 * session-ratings (ratings/), npc-cards (npc/).
 * Код суб-модулей работает как раньше; настройки хранятся под старыми
 * namespace — миграция данных не нужна; в «Настройках» они собраны под
 * 🔥 Cinema (см. categorizeEntry). Общий socket-канал module.burn-cinema
 * (сообщения различаются полем type, коллизий нет).
 */

const CARDS = [
  {
    id: "casting",
    title: "Casting Call",
    icon: "fa-solid fa-masks-theater",
    run: () => game.burnCinema?.openCasting?.()
  },
  {
    id: "narrator",
    title: "Narrator",
    icon: "fa-solid fa-scroll",
    gmOnly: true,
    run: () => game.burnCinema?.openNarrator?.()
  },
  {
    id: "screens",
    title: "Loading Screens",
    icon: "fa-solid fa-photo-film",
    gmOnly: true,
    run: () => game.burnCinema?.openScreens?.()
  },
  {
    id: "ratings",
    title: "Session Ratings",
    icon: "fa-solid fa-clapperboard",
    run: () => game.burnCinema?.openRatings?.()
  },
  {
    id: "npc",
    title: "NPC Cards",
    icon: "fa-solid fa-id-card",
    run: () => game.burnCinema?.openNpc?.()
  },
  {
    id: "madness",
    titleKey: "burncinema.Madness.Title",
    icon: "fa-solid fa-brain",
    gmOnly: true,
    run: () => game.burnCinema?.openMadness?.()
  },
  {
    id: "inspect",
    titleKey: "BURNINSPECT.TileName",
    icon: "fa-solid fa-magnifying-glass",
    gmOnly: true,
    run: () => game.burnCinema?.openInspect?.()
  },
  {
    id: "journal",
    titleKey: "BURNINSPECT.Journal.Name",
    icon: "fa-solid fa-book-open",
    run: () => game.burnCinema?.openJournal?.()
  },
  {
    id: "loot",
    titleKey: "BURNLOOT.TileName",
    playerTitleKey: "BURNLOOT.Settings.Looks.Name",
    icon: "fa-solid fa-sack",
    run: () => game.burnCinema?.openLoot?.()
  },
  {
    id: "audience",
    titleKey: "BURNAUDIENCE.Title",
    icon: "fa-solid fa-hands-clapping",
    gmOnly: true,
    run: () => game.burnCinema?.openAudience?.()
  }
];

/* ------------------------- Раздел в «Настройках» -------------------------- */

// Foundry раскладывает настройки по модулю, чей id совпадает с namespace.
// Старых модулей больше нет, и настройки суб-модулей падали в «Не назначено».
const LEGACY_NS = new Set([
  "casting-call", "narrator-text", "epic-loading-screens", "session-ratings", "npc-cards"
]);

function categorizeEntry(wrapped, namespace, ...args) {
  // Исходный метод зовём всегда: обёртку WRAPPER, которая не передаёт вызов
  // дальше, libWrapper снимает.
  const category = wrapped(namespace, ...args);
  const cinema = LEGACY_NS.has(namespace) ? game.modules.get("burn-cinema") : null;
  return cinema ? { id: cinema.id, label: cinema.title } : category;
}

Hooks.once("setup", () => {
  const path = "foundry.applications.settings.SettingsConfig.prototype._categorizeEntry";
  const proto = foundry.applications.settings?.SettingsConfig?.prototype;
  if (typeof proto?._categorizeEntry !== "function") {
    console.warn("burn-cinema | нет SettingsConfig#_categorizeEntry — настройки останутся в «Не назначено»");
    return;
  }
  try {
    if (globalThis.libWrapper) libWrapper.register("burn-cinema", path, categorizeEntry, "WRAPPER");
    else {
      const original = proto._categorizeEntry;
      proto._categorizeEntry = function (...args) { return categorizeEntry.call(this, original.bind(this), ...args); };
    }
  } catch (err) {
    console.error("burn-cinema | не удалось собрать настройки под 🔥 Cinema", err);
  }
});

// Каждая часть — отдельная плитка в папке 🔥 Burn (плоский список)
Hooks.once("ready", () => {
  CARDS.forEach((c, i) => {
    Hooks.callAll("hubRegisterTile", {
      moduleId: `cinema-${c.id}`,
      title: (!game.user.isGM && c.playerTitleKey) ? game.i18n.localize(c.playerTitleKey)
        : c.titleKey ? game.i18n.localize(c.titleKey) : c.title,
      icon: c.icon,
      order: 30 + i,
      gmOnly: c.gmOnly,
      onClick: c.run
    });
  });
});

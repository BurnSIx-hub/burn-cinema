/** 🔥 Добыча — мешочек на токене. Виден только ГМу: есть ли что-то на теле. */

import { MODULE_ID, FLAG, bodyTab } from "./logic.mjs";
import { getRecord } from "./store.mjs";

const SRC = `modules/${MODULE_ID}/loot/assets/badge.png`;
const NAME = "burnLootBadge";

export function drawBadge(token) {
  if (!game.user?.isGM || !token || token.destroyed) return;
  let s = token.children.find((c) => c.name === NAME);
  const on = game.settings.get(MODULE_ID, "lootBadges");
  const tab = on ? bodyTab(getRecord(token.document.flags?.[MODULE_ID]?.[FLAG]?.key)) : "none";
  if (tab === "none") {
    s?.destroy();
    return;
  }
  if (!s) {
    s = PIXI.Sprite.from(SRC);
    s.name = NAME;
    s.eventMode = "none";
    s.anchor.set(1, 1);
    s.zIndex = 1000;
    token.addChild(s);
  }
  const size = Math.max(24, Math.min(token.w, token.h, canvas.dimensions.size * 1.5) * 0.36);
  s.width = s.height = size;
  s.position.set(token.w, token.h);
  // Всё забрано — бледный серый мешочек.
  s.alpha = tab === "done" ? 0.45 : 1;
  s.tint = tab === "done" ? 0x8a8a8a : 0xffffff;
}

export function drawAllBadges() {
  if (!canvas?.ready) return;
  for (const t of canvas.tokens.placeables) drawBadge(t);
}

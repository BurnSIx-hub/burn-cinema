/**
 * Хранилище «Восприятия безумия».
 *
 * Колода (madnessDeck) и состояния целей (madnessTargets) — world-настройки.
 * Пишет только ГМ, читают все: цель берёт своё состояние сама и следит за
 * ним через onChange, так что ГМу не нужно быть онлайн, когда игрок жмёт F5.
 *
 * Стоп — флаг на User игрока: его ставит сам игрок (на себя права есть),
 * снимает ГМ.
 */

import {
  MODULE_ID, SETTING_DECK, SETTING_TARGETS, SETTING_PRESETS, SETTING_MUSIC_PRESETS,
  FLAG_STOP, defaultTarget
} from "./constants.js";

const clone = (v) => foundry.utils.deepClone(v);

/**
 * Записи строго по одной, и читаем уже в очереди. Настройка пишется целиком:
 * два быстрых щелчка по разным карточкам читали одно и то же старое состояние,
 * и второй стирал первый.
 */
let queue = Promise.resolve();
function queued(fn) {
  const p = queue.then(fn);
  queue = p.catch(() => {});
  return p;
}

/* --------------------------------- Колода -------------------------------- */

/** Все видения (копия — безопасно мутировать). */
export function getDeck() {
  return clone(game.settings.get(MODULE_ID, SETTING_DECK) ?? []);
}

export function getVision(id) {
  return getDeck().find((v) => v.id === id) ?? null;
}

/** Добавить или заменить видение по id. */
export const saveVision = (vision) => queued(async () => {
  const deck = getDeck();
  const i = deck.findIndex((v) => v.id === vision.id);
  if (i >= 0) deck[i] = vision; else deck.push(vision);
  await game.settings.set(MODULE_ID, SETTING_DECK, deck);
  return vision;
});

/** Удалить видение из колоды и из наборов всех целей. */
export const deleteVision = (id) => queued(async () => {
  await game.settings.set(MODULE_ID, SETTING_DECK, getDeck().filter((v) => v.id !== id));
  const all = getAllTargets();
  let dirty = false;
  for (const t of Object.values(all)) {
    const held = (t.held ?? []).filter((x) => x !== id);
    const ambient = (t.ambient ?? []).filter((x) => x !== id);
    if (held.length !== (t.held ?? []).length || ambient.length !== (t.ambient ?? []).length) {
      t.held = held; t.ambient = ambient; dirty = true;
    }
  }
  if (dirty) await game.settings.set(MODULE_ID, SETTING_TARGETS, all);
});

/* --------------------------------- Цели ---------------------------------- */

export function getAllTargets() {
  return clone(game.settings.get(MODULE_ID, SETTING_TARGETS) ?? {});
}

/** Состояние цели, слитое с дефолтами (никогда не null). */
export function getTarget(userId) {
  const raw = getAllTargets()[userId] ?? {};
  return foundry.utils.mergeObject(defaultTarget(), raw, { inplace: false });
}

/**
 * Обновить состояние цели. Массивы (held, ambient) в patch заменяются
 * целиком, вложенные объекты (music) сливаются. patch — объект или функция
 * от нынешнего состояния: набор «держать» считается уже в очереди записи.
 */
export const updateTarget = (userId, change) => queued(async () => {
  const all = getAllTargets();
  const cur = foundry.utils.mergeObject(defaultTarget(), all[userId] ?? {}, { inplace: false });
  const patch = typeof change === "function" ? change(clone(cur)) : change;
  const next = foundry.utils.mergeObject(cur, patch, { inplace: false });
  for (const k of ["held", "ambient"]) if (Array.isArray(patch[k])) next[k] = [...patch[k]];
  // Трек заменяем целиком: слияние оставило бы поля прошлого трека
  // (streamUrl файла перебил бы новый ролик YouTube).
  if (patch.music?.track) next.music.track = { ...patch.music.track };
  all[userId] = next;
  await game.settings.set(MODULE_ID, SETTING_TARGETS, all);
  return next;
});

/** Снять всё у всех: фон 0, ничего не держится, своя музыка выключена. */
export const stopAllTargets = () => queued(async () => {
  const all = getAllTargets();
  for (const [id, t] of Object.entries(all)) {
    if (!game.users.has(id)) { delete all[id]; continue; } // игрока удалили
    t.intensity = 0;
    t.held = [];
    if (t.music) t.music.enabled = false;
  }
  await game.settings.set(MODULE_ID, SETTING_TARGETS, all);
});

/** Цель «что-то видит»: фон, удержание или своя музыка. */
export function isTargetActive(t) {
  return (t.intensity | 0) > 0 || (t.held?.length ?? 0) > 0 || !!t.music?.enabled;
}

/* --------------------------------- Стоп ---------------------------------- */

export function isStopped(user) {
  return !!user?.getFlag(MODULE_ID, FLAG_STOP);
}

/** Игрок жмёт стоп — ставит флаг на себя. */
export async function setStop(user) {
  await user.setFlag(MODULE_ID, FLAG_STOP, Date.now());
}

/** ГМ снимает стоп. */
export async function clearStop(user) {
  await user.unsetFlag(MODULE_ID, FLAG_STOP);
}

/* ----------------------- Библиотека картинок облика ---------------------- */

export function getPresets() {
  return clone(game.settings.get(MODULE_ID, SETTING_PRESETS) ?? []);
}

export const addPreset = (name, src) => queued(async () => {
  const list = getPresets();
  if (!list.some((p) => p.src === src)) {
    list.push({ id: foundry.utils.randomID(), name: name || src, src });
    await game.settings.set(MODULE_ID, SETTING_PRESETS, list);
  }
});

export const removePreset = (id) => queued(() =>
  game.settings.set(MODULE_ID, SETTING_PRESETS, getPresets().filter((p) => p.id !== id)));

/* ------------------------ Библиотека музыки безумия ---------------------- */

export function getMusicPresets() {
  return clone(game.settings.get(MODULE_ID, SETTING_MUSIC_PRESETS) ?? []);
}

export const addMusicPreset = (name, track) => queued(async () => {
  const list = getMusicPresets();
  const key = (t) => `${t?.streamUrl ?? ""}|${t?.videoId ?? ""}`;
  if (!list.some((p) => key(p.track) === key(track))) {
    list.push({ id: foundry.utils.randomID(), name: name || "track", track });
    await game.settings.set(MODULE_ID, SETTING_MUSIC_PRESETS, list);
  }
});

export const removeMusicPreset = (id) => queued(() =>
  game.settings.set(MODULE_ID, SETTING_MUSIC_PRESETS, getMusicPresets().filter((p) => p.id !== id)));

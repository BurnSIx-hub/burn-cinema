/**
 * «Музыка безумия» — интеграция с Lazy Music.
 *
 * ЗАДАЧА: цель слышит СВОЙ трек вместо общего; остальные игроки слышат
 * общий и никогда — трек цели.
 *
 * КАК: на клиенте цели патчим статические методы PlayerReceiver из Lazy Music.
 * У Lazy Music один плеер на клиент, поэтому одновременно звучит либо общий
 * трек, либо трек безумия:
 *  - с изоляцией команды общей музыки (play/pause/stop/seek/restoreState)
 *    к цели не доходят, пока играет трек безумия;
 *  - без изоляции следующий общий трек (или стоп) сменяет трек безумия —
 *    дальше цель слушает общую музыку вместе со всеми.
 * Громкость (gmvol, ползунок Foundry) не блокируем — иначе цель не смогла бы
 * убавить звук.
 *
 * Зависимость мягкая: если Lazy Music не установлен/выключен — функции просто
 * возвращают false, остальной модуль работает как раньше.
 */

import { fileTitle } from "./constants.js";

const LM_SOCKET = "module.lazy-music";
/** Метка на классе PlayerReceiver: патч уже стоит (храним в ней оригиналы). */
const PATCHED = Symbol.for("burn-cinema.madness.lazyMusicPatch");

/** Путь к модулю Lazy Music с учётом routePrefix — чтобы получить ТОТ ЖЕ
 *  экземпляр ES-модуля, который импортировал сам Lazy Music (иначе патч уйдёт
 *  в чужую копию класса и ничего не даст). */
function lmPath(file) {
  const p = `modules/lazy-music/scripts/${file}`;
  return foundry.utils.getRoute?.(p) ?? `/${p}`;
}

let _patching = null;   // Promise<boolean>: патч ставится один раз на страницу
let _orig = null;       // оригинальные методы PlayerReceiver
let _receiver = null;   // сам PlayerReceiver
let _mini = null;       // мини-плеер Lazy Music (название трека у игрока)
let _loudness = null;   // ровная громкость Lazy Music (множитель трека)
let _lock = false;      // изоляция: общая музыка не перебивает трек безумия
let _internal = false;  // идёт наш собственный вызов — пропускаем сквозь патч
let _trackKey = null;   // какой трек безумия играет (чтобы не перезапускать тот же)
let _run = null;        // запуск ГМ: трек + момент нажатия «Включить у цели»
const SPENT = "burn-cinema.madnessSpentRun"; // запуск, который уже сменила общая музыка: не повторять и после F5
let _sharedId = null;   // id общего трека: его же пауза и повтор трек безумия не сменяют
let _failed = false;    // трек не заиграл (удалён, запрещён к показу) — сказать ГМ
let _length = 0;        // длина файла, с: конец трека отличаем от паузы системы
let _sharedTitle = "";  // название общего трека — его и показывает мини-плеер
let _onChange = null;   // играет ли трек безумия — сообщить движку
let _track = null;      // payload трека безумия — чтобы повторить его по окончании
let _watch = null;      // таймер: не кончился ли трек безумия

/** optional: файла может не быть в старой версии Lazy Music (loudness.mjs
 *  появился в 2.14) — тогда молча обходимся без него. */
async function importLM(file, { optional = false } = {}) {
  try {
    return await import(lmPath(file));
  } catch (err) {
    if (!optional) console.warn(`burn-cinema | Lazy Music: не загрузился ${file} — музыка безумия отключена`, err);
    return null;
  }
}

function changed() {
  try { _onChange?.(); } catch (err) { console.warn("burn-cinema | безумие: музыка", err); }
}

/** Название трека из команды Lazy Music (play — трек, restoreState — состояние). */
function sharedTrackOf(name, args) {
  if (name === "play") return args[0] ?? null;
  if (name === "restoreState") return args[0]?.playback?.track ?? null;
  return null;
}

function showTitle(title) {
  if (!game.user.isGM) _mini?.update?.({ title });
}

/**
 * Поставить патч-перехватчик на приёмник Lazy Music.
 * Движок синхронизируется несколько раз подряд (ready, canvasReady, onChange):
 * все вызовы ждут один и тот же промис, иначе второй вызов принял бы уже
 * поставленный перехватчик за оригинал, и тот вызывал бы сам себя.
 */
function ensurePatched() {
  _patching ??= (async () => {
    // Выключенный модуль с диска тоже импортируется, но играть в нём некому управлять.
    if (!game.modules.get("lazy-music")?.active) return false;
    const PR = (await importLM("player-receiver.mjs"))?.PlayerReceiver;
    if (!PR) return false;
    _mini = (await importLM("mini-player.mjs", { optional: true }))?.LMMini ?? null;
    _loudness = (await importLM("loudness.mjs", { optional: true }))?.LMLoudness ?? null;
    _receiver = PR;

    _orig = PR[PATCHED] ?? {
      play: PR.play.bind(PR),
      pause: PR.pause.bind(PR),
      stop: PR.stop.bind(PR),
      seek: PR.seek.bind(PR),
      restoreState: PR.restoreState.bind(PR)
    };

    const guard = (name) => (...args) => {
      // Своя команда или трека безумия нет — Lazy Music работает как обычно.
      if (_internal || !_trackKey) return _orig[name](...args);

      const shared = sharedTrackOf(name, args);
      const same = !!shared && idOf(shared) === _sharedId;
      if (shared) { _sharedTitle = shared.displayTitle || shared.title || ""; _sharedId = idOf(shared); }

      if (_lock) {
        // Громкость Мастера из состояния всё равно применяем.
        if (name === "restoreState") PR.setGMVolume(args[0]?.gmVolume ?? 1);
        if (shared) showTitle(_sharedTitle);
        return;
      }
      // Без изоляции пауза и перемотка относятся к общему треку, не к нашему.
      if (name === "pause" || name === "seek") return;
      // Ответ на state-request и тот же трек после паузы или на повторе — не новая музыка.
      if (name === "restoreState") {
        PR.setGMVolume(args[0]?.gmVolume ?? 1);
        showTitle(_sharedTitle);
        return;
      }
      if (name === "play" && same) return showTitle(_sharedTitle);

      // Без изоляции новый общий трек (или стоп) сменяет трек безумия.
      try { sessionStorage.setItem(SPENT, _run); } catch { /* без памяти — просто повторится после F5 */ }
      _trackKey = null;
      _track = null;
      _run = null;
      const result = _orig[name](...args);
      changed();
      return result;
    };
    for (const name of Object.keys(_orig)) PR[name] = guard(name);
    PR[PATCHED] = _orig;
    return true;
  })();
  return _patching;
}

/**
 * Трек безумия по окончании начинается заново. У Lazy Music один плеер и
 * своего повтора нет: раньше после конца трека у цели наступала тишина —
 * общая музыка с изоляцией к ней не доходит. Конец трека — плеер стоит не
 * в начале и не на нашей паузе (команды паузы к треку безумия не доходят).
 */
function watchEnd() {
  if (_watch) return;
  let idle = 0;
  _watch = setInterval(() => {
    if (!_trackKey || !_track) { clearInterval(_watch); _watch = null; return; }
    const st = _receiver?.status?.();
    // Десять секунд стоим на нуле — трек не заиграл.
    idle = !st || (st.paused && st.pos < 1) ? idle + 1 : 0;
    if (_failed !== idle >= 5) { _failed = idle >= 5; changed(); }
    if (!st?.paused || st.pos < 1 || _receiver._intentionalPause) return;
    // Файл остановила система (наушники, клавиша паузы) — продолжит сам Lazy Music, с того же места.
    if (st.mode === "stream" && _length && st.pos < _length - 2) return;
    // У YouTube «не играет» — это и буферизация; конец — только состояние ENDED (0).
    if (st.mode === "yt" && window.YT?.get?.("lazy-music-yt-player")?.getPlayerState?.() !== 0) return;
    _internal = true;
    try {
      _orig.play(payloadFor(_track), { autoplay: true, showBanner: false });
    } catch (err) {
      console.warn("burn-cinema | безумие: не удалось повторить трек", err);
    } finally {
      _internal = false;
    }
  }, 2000);
}

const idOf = (t) => t?.videoId ?? t?.id ?? null;
const spentRun = () => { try { return sessionStorage.getItem(SPENT); } catch { return null; } };

/** Узнать длину файла: плеер Lazy Music её не сообщает. */
function measure(track) {
  _length = 0;
  if (!track.streamUrl) return;
  const a = new Audio();
  a.preload = "metadata";
  a.onloadedmetadata = () => {
    if (_track === track && Number.isFinite(a.duration)) _length = a.duration;
    a.removeAttribute("src");
    a.load();
  };
  a.src = track.streamUrl;
}

/** Ключ трека — чтобы повторная синхронизация не перезапускала ту же композицию. */
function trackKey(t) {
  return t ? `${t.streamUrl ?? ""}|${t.videoId ?? t.id ?? ""}` : null;
}

/**
 * Трек для PlayerReceiver.play: с id (по нему Lazy Music ведёт журнал и
 * выравнивает громкость) и с названием общего трека — мини-плеер не должен
 * выдать подмену, как не выдаёт её погашенный баннер.
 */
function payloadFor(track) {
  const p = { ...track, position: 0 };
  if (!p.videoId && !p.id && p.streamUrl) {
    const base = fileTitle(p.streamUrl);
    // Файлы кэша Lazy Music: «Исполнитель — Название [id ролика]», в старых версиях — просто id.
    const id = /^(?:.* )?\[([A-Za-z0-9_-]{11})\]$/.exec(base)?.[1] ?? (/^[A-Za-z0-9_-]{11}$/.test(base) ? base : null);
    if (id) p.videoId = p.id = id;
    else p.id = `file:${base}`;
  }
  if (p.streamUrl && p.gain == null && _loudness) p.gain = _loudness.gain(p.videoId ?? p.id);
  p.title = p.displayTitle = _sharedTitle;
  return p;
}

/**
 * Запустить трек безумия у ЭТОГО клиента.
 * @param {object} track    payload для PlayerReceiver.play
 * @param {boolean} isolate глушить ли общую музыку
 * @param {number} since    момент нажатия «Включить у цели» (новый запуск)
 */
export async function startMadnessMusic(track, { isolate = true, since = null } = {}) {
  if (!track) return false;
  if (!(await ensurePatched())) return false;

  const key = trackKey(track);
  const run = `${key}#${since ?? ""}`;
  if (run === spentRun()) return true; // общая музыка уже сменила этот запуск
  _lock = !!isolate;
  if (key === _trackKey) { _run = run; return true; } // уже играет — не дёргаем заново

  if (!_trackKey) {
    const cur = window._lmCurrentTrack;
    _sharedTitle = cur?.displayTitle || cur?.title || "";
    _sharedId = idOf(cur);
  }
  _internal = true;
  try {
    // showBanner:false — баннер с названием выдал бы подмену.
    _orig.play(payloadFor(track), { autoplay: true, showBanner: false });
    _trackKey = key;
    _track = track;
    _run = run;
    _failed = false;
    measure(track);
  } finally {
    _internal = false;
  }
  watchEnd();
  changed();
  return true;
}

/** Заглушить трек безумия и вернуть цель к общей музыке. */
export async function stopMadnessMusic() {
  // Трек безумия не играет — ничего не трогаем. Иначе каждая синхронизация
  // (любая правка колоды) обрывала бы цели общую музыку.
  if (!_trackKey) { _lock = false; return; }
  if (!(await ensurePatched())) return;
  _internal = true;
  try {
    _orig.stop();
  } catch (err) {
    console.warn("burn-cinema | безумие: не удалось остановить трек", err);
  } finally {
    _internal = false;
  }
  _lock = false;
  _trackKey = null;
  _track = null;
  _run = null;
  _failed = false;
  changed();

  // Попросить у ведущего музыку ГМ её состояние — цель «возвращается в строй».
  game.socket.emit(LM_SOCKET, { action: "state-request", payload: {}, senderId: game.user.id, targetId: null });
}

/** Играет ли сейчас трек безумия (для статуса у ГМ). */
export function isMadnessMusicOn() { return !!_trackKey; }

/** Трек включён, но так и не заиграл. */
export function isMadnessMusicFailed() { return !!_trackKey && _failed; }

/** Движок узнаёт, что трек безумия начался или кончился. */
export function onMadnessMusicChange(fn) { _onChange = fn; }

/* ------------------------- Сторона ГМ: сбор трека ------------------------- */

/** Текущий трек, играющий у ГМ в Lazy Music (для кнопки «взять текущий»). */
export async function currentLazyMusicTrack() {
  try {
    const { LMApp } = await import(lmPath("app.mjs"));
    const app = LMApp?._instance;
    const t = app?.track;
    if (!t) return null;
    const out = {
      source: t.source ?? "youtube",
      videoId: t.id,
      id: t.id,
      title: t.displayTitle || t.title || "",
      displayTitle: t.displayTitle || t.title || "",
      albumArt: t.albumArt,
      position: 0
    };
    // Relay-режим: относительный путь к кэшу — каждый клиент качает со своего Foundry.
    // Пока новый трек качается, там ещё файл прошлого.
    if (app._relayUrl && app._loadingId !== t.id) out.streamUrl = app._relayUrl;
    return out;
  } catch (_e) {
    return null;
  }
}

/**
 * Разобрать ввод ГМ: ссылка/ID YouTube либо путь к аудиофайлу в Data.
 * @returns {object|null} payload для PlayerReceiver.play
 */
export function parseTrackInput(input) {
  const s = String(input ?? "").trim();
  if (!s) return null;

  const yt = s.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/)
    ?? s.match(/^([A-Za-z0-9_-]{11})$/);
  if (yt) {
    const id = yt[1];
    return { source: "youtube", videoId: id, id, title: id, displayTitle: id, position: 0 };
  }

  if (/\.(m4a|aac|mp3|ogg|wav|webm|opus|flac)(\?.*)?$/i.test(s)) {
    const name = fileTitle(s);
    return { streamUrl: s, title: name, displayTitle: name, position: 0 };
  }
  return null;
}

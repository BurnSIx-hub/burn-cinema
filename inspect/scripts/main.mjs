/**
 * 🔥 Осмотр предметов — квестовый осмотр предметов, стен, дверей и тел.
 *
 * Зона осмотра — регион с поведением «burn-cinema.inspect», в том числе у
 * стены, двери и токена (targets.mjs). Игрок наводит курсор на зону: курсор
 * становится лупой, контур подсвечивается. По клику над зоной появляется
 * пергаментная плашка: сперва «Видно сразу», под ним кнопки проверок.
 *
 * Тексты зоны (text, textFail, gmNote) в регионе НЕ лежат: они в файле
 * хранилища у ГМа (store.mjs), в регионе только system.textKey. Сервер
 * Foundry отдаёт игрокам весь мир без фильтра, поэтому тексты уходят
 * игроку только в момент осмотра и только адресату.
 *
 * Поток клика у игрока:
 *   клиент игрока: хит-тест по форме региона → дистанция → (бросок навыка:
 *   сразу или по кнопке в плашке) → сокет «inspect.request» только активному
 *   ГМу → ГМ (по id отправителя от сервера): дистанция, состояние предмета,
 *   «один раз», итог, память, отчёт → сокет «inspect.show» с recipients
 *   только адресатам → плашка над зоной.
 * Без ГМа в игре осмотр невозможен: игрок видит объяснение.
 *
 * Формат данных для внешних инструментов (Картограф) — inspect/FORMAT.md.
 */

import {
  MODULE_ID, BEHAVIOR_TYPE, FLAG_SEEN, VISIBILITY, REPEAT, CHECK, OUTCOME, TARGET, ACT, DEFAULTS,
  normalizeSystem, memoryKey, statesOf, secretFor, seenState, rememberedOf, planInspection, resolveCheck,
  composeView, memoryUpdate, targetsFor, isBlank, distToPolygons, pxToUnits, inRange, placePlaque
} from "./logic.mjs";
import { openInspectManager, openInspectEditor } from "./manager.mjs";
import { nameOf, checkerOf, sameLevel, regionPolys, zoneSeen } from "./zones.mjs";
import { claimSkillRoll } from "../../scripts/roll-check.mjs";
import { loadStore, getSecret } from "./store.mjs";
import { migrateLegacyTexts } from "./migrate.mjs";
import { currentState, targetVisible, tokenOf, wallsOf, isSecretDoor, registerTargetHooks } from "./targets.mjs";
import { plaqueHtml, viewData, withoutSecrets, skillLabel, checkLabel, enrich } from "./plaque.mjs";
import { dressPictures } from "./pictures.mjs";
import { findParts } from "./finds.mjs";
import { recordFind, sketchOf, journalError } from "./journal-store.mjs";
import { openJournal, onJournalSocket } from "./journal.mjs";
import { registerGlint, noteLooked, forgetLooked, makeGlint } from "./glint.mjs";

const SOCKET = `module.${MODULE_ID}`;
const L = (k) => game.i18n.localize(`BURNINSPECT.${k}`);
const LF = (k, d) => game.i18n.format(`BURNINSPECT.${k}`, d);

/* ═════════════════════════ Тип поведения региона ═════════════════════════ */

function skillChoices() {
  const skills = globalThis.CONFIG?.DND5E?.skills;
  if (!skills) return { prc: "Perception", inv: "Investigation" };
  const out = {};
  for (const [k, v] of Object.entries(skills)) out[k] = game.i18n.localize(v.label ?? k);
  return out;
}

function defineBehaviorType() {
  const { fields } = foundry.data;
  const choices = (en, prefix) => Object.fromEntries(Object.values(en).map((v) => [v, `BURNINSPECT.${prefix}.${v}`]));

  return class InspectBehaviorType extends foundry.data.regionBehaviors.RegionBehaviorType {
    static LOCALIZATION_PREFIXES = ["BURNINSPECT.Behavior"];

    static defineSchema() {
      return {
        textKey: new fields.StringField({ required: true, blank: true, initial: DEFAULTS.textKey }),
        title: new fields.StringField({ required: true, blank: true, initial: DEFAULTS.title }),
        checkMode: new fields.StringField({ required: true, initial: DEFAULTS.checkMode, choices: choices(CHECK, "Check") }),
        skill: new fields.StringField({ required: true, initial: DEFAULTS.skill, choices: skillChoices }),
        dc: new fields.NumberField({ required: true, nullable: false, integer: true, min: 0, max: 40, initial: DEFAULTS.dc }),
        visibility: new fields.StringField({ required: true, initial: DEFAULTS.visibility, choices: choices(VISIBILITY, "Visibility") }),
        range: new fields.NumberField({ required: true, nullable: false, min: 0, initial: DEFAULTS.range }),
        repeat: new fields.StringField({ required: true, initial: DEFAULTS.repeat, choices: choices(REPEAT, "Repeat") }),
        sound: new fields.FilePathField({ required: false, blank: true, categories: ["AUDIO"], initial: DEFAULTS.sound }),
        duration: new fields.NumberField({ required: true, nullable: false, min: 0, initial: DEFAULTS.duration }),
        target: new fields.SchemaField({
          kind: new fields.StringField({ required: true, blank: true, initial: TARGET.NONE, choices: Object.values(TARGET) }),
          walls: new fields.ArrayField(new fields.StringField({ required: true, blank: false }))
        }),
        states: new fields.ArrayField(new fields.SchemaField({
          id: new fields.StringField({ required: true, blank: false }),
          intro: new fields.BooleanField(),
          checks: new fields.ArrayField(new fields.SchemaField({
            id: new fields.StringField({ required: true, blank: false }),
            act: new fields.StringField({ required: true, initial: ACT.LOOK, choices: Object.values(ACT) }),
            skill: new fields.StringField({ required: true, initial: DEFAULTS.skill }),
            mode: new fields.StringField({ required: true, initial: CHECK.ROLL, choices: [CHECK.ROLL, CHECK.PASSIVE] }),
            dc: new fields.NumberField({ required: true, nullable: false, integer: true, min: 0, max: 40, initial: DEFAULTS.dc })
          }))
        }))
      };
    }

    /** Осмотр не подписан на события региона: клик ловит canvas. */
    async _handleRegionEvent() {}
  };
}

/* ═════════════════════════════ Зоны на сцене ═════════════════════════════ */

function listZones(scene = canvas?.scene) {
  if (!scene) return [];
  const level = canvas?.level?.id;
  const out = [];
  for (const region of scene.regions) {
    if (level && typeof region.includedInLevel === "function" && !region.includedInLevel(level)) continue;
    for (const behavior of region.behaviors) {
      if (behavior.type !== BEHAVIOR_TYPE || behavior.disabled) continue;
      out.push({ region, behavior });
    }
  }
  return out;
}

/** Токен, которым игрок осматривает: выделенный, иначе свой персонаж, иначе ближайший свой. */
function pickToken(point) {
  const own = (t) => t.document.isOwner && t.actor;
  const controlled = canvas.tokens.controlled.filter(own);
  if (controlled.length) return controlled[0];
  const charTok = game.user.character?.getActiveTokens?.(false, false)?.find((t) => t.scene === canvas.scene || t.document?.parent === canvas.scene);
  if (charTok) return charTok;
  const mine = canvas.tokens.placeables.filter(own);
  if (!mine.length) return null;
  mine.sort((a, b) => Math.hypot(a.center.x - point.x, a.center.y - point.y) - Math.hypot(b.center.x - point.x, b.center.y - point.y));
  return mine[0];
}

/** Ключ памяти — как у ГМа в resolveRequest: актёр токена, иначе персонаж пользователя. */
function keyFor(token) {
  const actorId = checkerOf(token?.actor, game.user)?.id;
  return memoryKey({ actorId, tokenId: token?.id, userId: game.user.id });
}

function distanceUnits(region, point) {
  if (region.polygonTree?.testPoint?.(point)) return 0;
  const px = distToPolygons(point.x, point.y, regionPolys(region));
  const d = canvas.dimensions;
  return pxToUnits(px, d.size, d.distance);
}

/** Центр рамки региона — точка по умолчанию для внешних вызовов. */
function regionCenter(region) {
  const b = region.bounds;
  return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : { x: 0, y: 0 };
}

/**
 * Видит ли игрок точку зоны (туман, зрение). ГМу — всегда. Токен видно целиком
 * или никак, это проверил targetVisible. У стены дальняя от игрока половина
 * полосы всегда вне зрения, поэтому смотрим и рядом с точкой.
 */
function pointVisible(point, zone) {
  if (game.user.isGM || !point || !canvas.visibility?.tokenVision) return true;
  const { kind } = normalizeSystem(zone.behavior.system).target;
  if (kind === TARGET.TOKEN) return true;
  const tolerance = kind === TARGET.NONE ? 2 : canvas.dimensions.size * 0.2 + 2;
  return canvas.visibility.testVisibility?.(point, { tolerance }) !== false;
}

/** Доступна ли зона этому пользователю сейчас: есть что смотреть и «один раз» её не погасил. */
function zoneOpen(zone, point) {
  if (game.user.isGM) return true;
  if (!targetVisible(zone.behavior)) return false;
  const tok = pickToken(point ?? regionCenter(zone.region));
  return planInspection(zone.behavior.system, currentState(zone.behavior), zoneSeen(zone.behavior, keyFor(tok))).allowed;
}

/** Зона под точкой сцены. Этаж, «один раз», видимость; вложенные — побеждает меньшая. */
function hitTest(point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  let best = null;
  for (const z of listZones()) {
    if (!z.region.polygonTree?.testPoint?.(point)) continue;
    if (!zoneOpen(z, point)) continue;
    const area = z.region.area ?? Infinity;
    if (!best || area < best.area) best = { ...z, area };
  }
  if (!best || !pointVisible(point, best)) return null;
  return best;
}

const asZone = (z) => ({ ...z, area: z.region.area ?? Infinity });

/** Зона токена или двери, доступная сейчас; null — её нет. */
function zoneOfTarget(doc, point = null) {
  const z = doc && listZones().find(({ behavior: b }) =>
    (doc.documentName === "Token" ? tokenOf(b) === doc : wallsOf(b).includes(doc)));
  return z && zoneOpen(z, point) ? asZone(z) : null;
}

/**
 * Зона под курсором. Токен, дверь и заметка забирают щелчок себе, но у чужого
 * токена своя зона: сам по себе щелчок по нему игроку ничего не даёт. Тело с
 * добычей открывает «Добыча», осмотр там — кнопкой в её окне.
 */
function zoneUnder(point, ev) {
  if (!eligible(ev)) return null;
  const tok = canvas.tokens.hover;
  if (tok) {
    if (game.user.isGM || tok.document.isOwner || game.burnCinema.loot?.bodyAt?.(point)) return null;
    return zoneOfTarget(tok.document, point);
  }
  return canvas.walls?.hover || canvas.notes?.hover ? null : hitTest(point);
}

/**
 * Зона по региону, поведению, токену или стене (документ или объект холста) —
 * для внешних хит-тестов, например луча по модели в 3D. Те же правила, что у
 * hitTest, кроме формы: включена, на текущем этаже, не погашена «один раз»;
 * видимость проверяется, только если дана point.
 */
function zoneOf(target, { point = null } = {}) {
  const doc = target?.document ?? target;
  if (!doc) return null;
  if (doc.documentName === "Token" || doc.documentName === "Wall") {
    const z = zoneOfTarget(doc, point);
    return z && (!point || pointVisible(point, z)) ? z : null;
  }
  let behavior = null;
  if (doc.documentName === "RegionBehavior") behavior = doc;
  else if (doc.documentName === "Region") behavior = doc.behaviors.find((b) => b.type === BEHAVIOR_TYPE && !b.disabled) ?? null;
  if (!behavior || behavior.type !== BEHAVIOR_TYPE || behavior.disabled) return null;
  const z = listZones().find((x) => x.behavior.id === behavior.id && x.region.id === behavior.parent?.id);
  if (!z || !zoneOpen(z, point)) return null;
  if (point && !pointVisible(point, z)) return null;
  return asZone(z);
}

/* ═════════════════════════════ Наведение ══════════════════════════════════ */

const ui_ = {
  hover: null, gfx: null, pulse: 0, label: null, down: null, plaque: null,
  plaqueSeq: 0,    // номер последней запрошенной плашки: устаревшую не показывать
  hoverEl: null,   // элемент, на котором сейчас висит класс курсора-лупы
  anchorFn: null,  // внешний расчёт якоря плашки (3D); null — по 2D-холсту
  glints: new Set(), // искры, которые сейчас играют
  token: null      // чем осматривали последний раз: им же бросят кнопки плашки
};

function overlayRoot() {
  let el = document.getElementById("burn-inspect-layer");
  if (!el) {
    el = document.createElement("div");
    el.id = "burn-inspect-layer";
    document.body.appendChild(el);
  }
  return el;
}

function eligible(ev) {
  if (!canvas?.ready || !canvas.scene) return false;
  if (canvas.activeLayer !== canvas.tokens) return false;
  if (ev && ev.buttons && ev.type === "pointermove") return false;
  // Игрок ставит область заклинания или призванное существо, ГМ выбирает место зоны
  if (canvas.regions?._placementContext || canvas.tokens._placementContext) return false;
  if (canvas.app.view.classList.contains("burn-inspect-picking")) return false;
  return true;
}

function setHover(hit, element = canvas.app?.view) {
  const same = hit && ui_.hover && hit.behavior.id === ui_.hover.behavior.id && element === ui_.hoverEl;
  if (same || (!hit && !ui_.hover)) return;
  ui_.hoverEl?.classList.remove("burn-inspect-cursor");
  ui_.hover = hit;
  ui_.hoverEl = hit ? (element ?? null) : null;
  ui_.hoverEl?.classList.add("burn-inspect-cursor");
  drawHighlight();
  drawHoverLabel();
  Hooks.callAll("burnCinema.inspectHover", hit ?? null);
}

function ensureGfx() {
  if (ui_.gfx && !ui_.gfx.destroyed && ui_.gfx.parent) return ui_.gfx;
  const g = new PIXI.Graphics();
  g.eventMode = "none";
  g.zIndex = 1000;
  (canvas.interface ?? canvas.stage).addChild(g);
  ui_.gfx = g;
  return g;
}

// Контур чертится один раз, а пульсирует прозрачностью всего слоя: строить
// фигуру заново на каждом кадре дорого для сложных регионов
function pulseHighlight() {
  const g = ui_.gfx;
  if (!g || g.destroyed) return;
  if (g.burnScale !== canvas.stage.scale.x) drawHighlight();
  g.alpha = 0.55 + 0.35 * Math.sin(ui_.pulse);
}

function drawHighlight() {
  const g = ensureGfx();
  g.clear();
  const z = ui_.hover;
  // С внешним якорем (3D) 2D-подсветку не рисуем: её не видно, подсвечивает мост.
  if (!z || ui_.anchorFn) return;
  const w = Math.max(2, 3 / (canvas.stage.scale.x || 1));
  const polys = z.region.polygons ?? [];
  g.lineStyle(0);
  g.beginFill(0xf3c76b, 0.08);
  for (const p of polys) {
    if (p.isPositive !== false) { g.drawPolygon(p.points); continue; }
    g.beginHole(); // вырез идёт следом за своей фигурой
    g.drawPolygon(p.points);
    g.endHole();
  }
  g.endFill();
  for (const p of polys) {
    // Мягкий ореол + чёткий контур.
    g.lineStyle({ width: w * 4, color: 0xf3c76b, alpha: 0.25, join: "round" });
    g.drawPolygon(p.points);
    g.lineStyle({ width: w, color: 0xffe2a0, alpha: 1, join: "round" });
    g.drawPolygon(p.points);
  }
  g.burnScale = canvas.stage.scale.x;
}

function drawHoverLabel() {
  ui_.label?.remove();
  ui_.label = null;
  const z = ui_.hover;
  const title = z ? normalizeSystem(z.behavior.system).title : "";
  if (!title) return;
  const el = document.createElement("div");
  el.className = "burn-inspect-hoverlabel";
  el.textContent = title;
  el.hidden = ui_.plaque?.behaviorId === z.behavior.id;
  overlayRoot().appendChild(el);
  ui_.label = el;
  positionLabel();
}

function anchorsFor(region) {
  if (ui_.anchorFn) {
    try {
      const a = ui_.anchorFn(region);
      if (a?.top && a?.bottom && [a.top.x, a.top.y, a.bottom.x, a.bottom.y].every(Number.isFinite)) {
        // Предмет далеко за кадром (например, точка -10000 за камерой) — как null:
        // спрятать, а не прижимать плашку к краю экрана.
        const w = window.innerWidth, h = window.innerHeight;
        const far = (pt) => pt.x < -w / 2 || pt.x > w * 1.5 || pt.y < -h / 2 || pt.y > h * 1.5;
        return far(a.top) && far(a.bottom) ? null : a;
      }
    } catch (e) {
      console.warn(`${MODULE_ID} | осмотр: внешний якорь упал`, e);
    }
    return null;
  }
  const b = region.bounds;
  if (!b) return null;
  const top = canvas.clientCoordinatesFromCanvas({ x: b.x + b.width / 2, y: b.y });
  const bottom = canvas.clientCoordinatesFromCanvas({ x: b.x + b.width / 2, y: b.y + b.height });
  return { top, bottom };
}

function positionLabel() {
  const el = ui_.label, z = ui_.hover;
  if (!el || !z) return;
  const a = anchorsFor(z.region);
  // Внешний якорь может временно не знать точку (предмет за кадром) — прячем подпись.
  el.style.visibility = a ? "" : "hidden";
  if (!a) return;
  el.style.left = `${a.top.x}px`;
  el.style.top = `${a.top.y - 8}px`;
}

function onTick() {
  if (ui_.hover) {
    ui_.pulse += 0.08;
    if (!ui_.anchorFn) pulseHighlight();
    positionLabel();
  }
  if (ui_.plaque) positionPlaque();
  for (const g of ui_.glints) positionGlint(g);
}

function onPointerMove(ev) {
  // Ядро шлёт холсту и свои события движения, когда мышь над окном или чатом
  if (!ev.isTrusted && document.elementFromPoint(ev.clientX, ev.clientY) !== canvas.app.view) return;
  setHover(canvas?.ready ? zoneUnder(canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }), ev) : null);
}

/** Правая кнопка по значку двери: левая её открывает, а места вокруг значка бывает мало. */
const doorZone = () => (game.user.isGM || !eligible() ? null : zoneOfTarget(canvas.walls?.hover?.document));

/**
 * Слушаем окно на захвате — раньше холста: ядро на этом же нажатии снимает
 * выделение с токена (если так настроено) и ставит область заклинания.
 */
function onPointerDown(ev) {
  if ((ev.button !== 0 && ev.button !== 2) || ev.target !== canvas?.app?.view) return;
  const p = canvas.ready ? canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }) : null;
  const hit = !p ? null : ev.button === 2 ? doorZone() : zoneUnder(p);
  ui_.down = { x: ev.clientX, y: ev.clientY, t: performance.now(), hit, button: ev.button, token: hit ? pickToken(p) : null };
  // Клик мимо плашки и мимо её зоны закрывает плашку. Правой кнопкой двигают карту.
  if (ev.button === 0 && ui_.plaque && hit?.behavior.id !== ui_.plaque.behaviorId) closePlaque();
}

function onPointerUp(ev) {
  const d = ui_.down;
  ui_.down = null;
  if (!d || ev.button !== d.button || !d.hit) return;
  if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 6 || performance.now() - d.t > 700) return;
  const p = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });
  const hit = d.button === 2 ? doorZone() : zoneUnder(p);
  if (!hit || hit.behavior.id !== d.hit.behavior.id) return;
  inspect(hit, p, ev, d.token).catch(onFail);
}

function onFail(err) {
  console.error(`${MODULE_ID} | осмотр упал`, err);
  ui.notifications.error(L("Error"));
}

function attachCanvas() {
  const view = canvas.app?.view;
  if (!view || view._burnInspect) return;
  view._burnInspect = true;
  view.addEventListener("pointermove", onPointerMove);
  view.addEventListener("pointerup", onPointerUp);
  view.addEventListener("pointerleave", () => setHover(null));
  canvas.app.ticker.add(onTick);
}

/* ═════════════════════════════ Осмотр ═════════════════════════════════════ */

const busy = new Set(); // зоны, осмотр которых ещё идёт: двойной щелчок бросил бы дважды

async function inspect(zone, point, ev, token = pickToken(point), checkId = null) {
  if (game.user.isGM) return showPlaque(gmPreview(zone));
  const id = zone.behavior.uuid;
  if (busy.has(id)) return;
  busy.add(id);
  try { await inspectAsPlayer(zone, ev, token, checkId); }
  finally { setTimeout(() => busy.delete(id), 600); }
}

/** checkId — проверка, выбранная кнопкой в плашке; null — щелчок по самому предмету. */
async function inspectAsPlayer(zone, ev, token, checkId) {
  const { region, behavior } = zone;
  const sys = normalizeSystem(behavior.system);
  ui_.token = token;

  if (!sameLevel(region, token?.document)) return showNotice(zone, L("TooFar"));
  if (sys.range) {
    if (!token) return showNotice(zone, L("NeedToken"));
    const dist = distanceUnits(region, token.center);
    if (!inRange(sys, dist)) return showNotice(zone, L("TooFar"));
  }

  if (!game.users.activeGM) return showNotice(zone, L("NoGM"));

  const state = currentState(behavior);
  const plan = planInspection(sys, state, zoneSeen(behavior, keyFor(token)));
  if (!plan.allowed) return;

  // Пока плашка висела, дверь могли открыть: её прежней проверки уже нет — покажем, что есть
  const check = checkId ? state.checks.find((c) => c.id === checkId) ?? null : plan.roll;
  let total = null;
  if (check) {
    const actor = checkerOf(token?.actor, game.user);
    if (!actor?.system?.skills || !actor.rollSkill) return showNotice(zone, L("NeedToken"));
    const rolls = await actor.rollSkill(
      { skill: check.skill, event: ev },
      {},
      { data: { flavor: LF("RollFlavor", { skill: skillLabel(check.skill), title: publicName(sys) }) } }
    );
    const roll = Array.isArray(rolls) ? rolls[0] : rolls;
    if (!roll) return; // игрок закрыл окно броска
    total = roll.total;
  }

  const req = {
    type: "inspect.request",
    behaviorUuid: behavior.uuid,
    tokenId: token?.id ?? null,
    check: check?.id ?? null,
    total
  };

  // ГМа могло не стать, пока игрок кидал кость.
  const gm = game.users.activeGM;
  if (!gm) return showNotice(zone, L("NoGM"));
  game.socket.emit(SOCKET, req, { recipients: [gm.id] });
}

/** Пакет для плашки у ГМа: все тексты нынешнего состояния сразу. */
function gmPreview({ region, behavior }) {
  const sys = normalizeSystem(behavior.system);
  const sec = getSecret(sys.textKey);
  const state = currentState(behavior) ?? statesOf(sys)[0];
  const texts = secretFor(sys, sec, state.id);
  const empty = `<em>${L("EmptyText")}</em>`;
  const parts = [];
  if (!isBlank(texts.text) || !state.checks.length) parts.push({ cls: "bip-text", html: texts.text || empty });
  for (const c of state.checks) {
    const t = texts.checks[c.id] ?? {};
    const how = c.mode === CHECK.PASSIVE ? L("Passive") : L("Roll");
    const what = c.act === ACT.LISTEN ? `${L("Listen")} · ${skillLabel(c.skill)}` : skillLabel(c.skill);
    parts.push({ cls: "bip-gm-check", html: `${what} · ${how} · ${L("DC")} ${c.dc}` });
    parts.push({ cls: "bip-gm-label", html: L("OnSuccess") });
    parts.push({ cls: "bip-text", html: t.ok || empty });
    parts.push({ cls: "bip-gm-label", html: L("OnFail") });
    parts.push({ cls: "bip-text", html: t.fail || (c.mode === CHECK.PASSIVE ? L("SilentFail") : L("DefaultFail")) });
  }
  if (!isBlank(sec.gmNote)) {
    parts.push({ cls: "bip-gm-label", html: L("GmOnly") });
    parts.push({ cls: "bip-gm-note", html: sec.gmNote });
  }
  return {
    sceneId: region.parent.id, regionId: region.id, behaviorId: behavior.id,
    title: sys.title, parts, gm: true, stateId: state.id, duration: 0, sound: ""
  };
}

/* ═══════════════════════════ Сторона ГМа ══════════════════════════════════ */

/**
 * Разбирает запрос игрока на клиенте ГМа. Отправителя называет сервер
 * (третий аргумент сокета), полю из пакета не верим. Дистанцию и «один раз»
 * ГМ проверяет сам. Возвращает пакет показа, адресатов и обновление памяти.
 */
function resolveRequest(req, senderId) {
  const behavior = typeof req?.behaviorUuid === "string" ? fromUuidSync(req.behaviorUuid) : null;
  if (!behavior || behavior.type !== BEHAVIOR_TYPE || behavior.disabled) return null;
  const region = behavior.parent;
  const scene = region?.parent;
  const sys = normalizeSystem(behavior.system);
  const user = game.users.get(senderId);
  if (!user || user.isGM) return null;
  // Зона — только на сцене, которую игрок сейчас смотрит: иначе по uuid из
  // консоли читались бы тексты любой сцены мира. После обрыва связи ГМ может
  // не знать его сцену — тогда хватит его токена на ней.
  if (!scene || (user.viewedScene && user.viewedScene !== scene.id)) return null;
  const tokenDoc = req.tokenId ? scene.tokens.get(req.tokenId) : null;
  if (req.tokenId && !tokenDoc) return null;
  if (tokenDoc && !tokenDoc.testUserPermission(user, "OWNER")) return null;
  if (!user.viewedScene && !tokenDoc) return null;
  // Что с предметом, решает ГМ: у игрока дверь могла ещё не успеть открыться
  const state = currentState(behavior);
  if (!state || (sys.target.kind === TARGET.TOKEN && (tokenOf(behavior)?.hidden ?? true))) return null;
  if (!sameLevel(region, tokenDoc)) return { deny: "TooFar", user, scene, region, behavior };
  const actor = checkerOf(tokenDoc?.actor, user);

  if (sys.range) {
    if (!tokenDoc) return { deny: "NeedToken", user, scene, region, behavior };
    // По сохранённому месту: x/center едут с анимацией, а в фоновой вкладке ГМа она стоит.
    const p = tokenDoc._source ?? tokenDoc;
    const c = { x: p.x + (p.width * scene.grid.size) / 2, y: p.y + (p.height * scene.grid.size) / 2 };
    const px = region.polygonTree?.testPoint?.(c) ? 0 : distToPolygons(c.x, c.y, regionPolys(region));
    if (!inRange(sys, pxToUnits(px, scene.grid.size, scene.grid.distance))) {
      return { deny: "TooFar", user, scene, region, behavior };
    }
  }

  const key = memoryKey({ actorId: actor?.id, tokenId: tokenDoc?.id, userId: user.id });
  const seen = zoneSeen(behavior, key);
  if (!planInspection(sys, state, seen).allowed) return null;

  const total = Number.isFinite(Number(req.total)) ? Number(req.total) : null;
  const remembered = rememberedOf(sys, state, seen);
  const check = state.checks.find((c) => c.id === req.check && c.mode === CHECK.ROLL) ?? null;
  const valueOf = (c) => (c.mode === CHECK.PASSIVE ? actor?.system?.skills?.[c.skill]?.passive : total);
  const fresh = {}; // итоги этого осмотра: сам бросок и пассивные проверки
  for (const c of state.checks) {
    if (!remembered[c.id] && (c === check || c.mode === CHECK.PASSIVE)) fresh[c.id] = resolveCheck(c, valueOf(c) ?? null);
  }
  const outcomes = { ...remembered, ...fresh };
  const secret = getSecret(sys.textKey);
  const texts = secretFor(sys, secret, state.id);

  const view = composeView(state, texts, outcomes);
  const show = {
    sceneId: scene.id, regionId: region.id, behaviorId: behavior.id,
    title: sys.title, stateId: state.id, check: check?.id ?? null,
    ...viewData(view),
    sound: sys.sound, duration: sys.duration
  };

  const active = game.users.filter((u) => u.active && !u.isGM).map((u) => u.id);
  const { users, chat } = targetsFor(sys, user.id, active);

  let memory = null;
  if (sys.repeat !== REPEAT.ALWAYS && (Object.keys(fresh).length || !seenState(seen, state.id))) {
    memory = {};
    for (const [k, v] of Object.entries({ u: user.id, t: Date.now(), ...memoryUpdate(state.id, fresh) })) {
      memory[`flags.${MODULE_ID}.${FLAG_SEEN}.${key}.${k}`] = v;
    }
  }

  return {
    show, view, users, chat, memory, behavior, sys, state, secret, user, tokenDoc, actor, total, key,
    check, needRoll: !!check && check.id in fresh, outcomes, fresh, valueOf,
    reveal: texts.reveal && Object.values(fresh).includes(OUTCOME.SUCCESS)
  };
}

const handling = new Set(); // осмотры в работе: зона и кто смотрит

async function handleRequest(req, senderId) {
  if (game.users.activeGM?.id !== game.user.id) return;
  await loadStore();
  const res = resolveRequest(req, senderId);
  if (!res) return;
  // Пока первый осмотр не записан в память, второй прошёл бы как первый
  const work = `${res.behavior.uuid}:${res.key}`;
  if (!res.deny) {
    if (handling.has(work)) return;
    handling.add(work);
  }
  try { await answerRequest(res); }
  finally { if (res.key) handling.delete(work); }
}

async function answerRequest(res) {
  // Итог броска из пакета — только если такой бросок есть в чате.
  if (!res.deny && res.needRoll && !(await claimSkillRoll({
    userId: res.user.id, actorId: res.actor?.id, skill: res.check.skill, total: res.total
  }))) {
    ui.notifications.warn(LF("GmRollMissing", { who: res.actor?.name ?? res.user.name, total: res.total ?? "—" }));
    res.deny = "RollMissing";
    res.scene = res.behavior.parent.parent;
    res.region = res.behavior.parent;
  }
  if (res.deny) {
    // Отказ — только объяснение, без текста зоны.
    const notice = {
      sceneId: res.scene.id, regionId: res.region.id, behaviorId: res.behavior.id,
      title: "", parts: [{ cls: "bip-notice", html: res.deny }], duration: 3, notice: true, i18n: true
    };
    game.socket.emit(SOCKET, { type: "inspect.show", data: notice }, { recipients: [res.user.id] });
    return;
  }
  const { show, users, chat, memory, behavior, sys, state, secret, user, tokenDoc, actor, check, outcomes, fresh } = res;
  noteLooked(behavior, res.key);
  const esc = foundry.utils.escapeHTML;

  // Текст уходит только адресатам: сервер шлёт пакет лишь их сокетам.
  // Кнопки проверок — только тому, кто осматривает.
  game.socket.emit(SOCKET, { type: "inspect.show", data: show }, { recipients: [user.id] });
  const others = users.filter((id) => id !== user.id);
  if (others.length && show.parts.length) {
    game.socket.emit(SOCKET, { type: "inspect.show", data: { ...show, acts: [] } }, { recipients: others });
  }

  noteInJournals(behavior, users, findParts(state.id, res.view.parts, withoutSecrets), tokenDoc).catch(journalError);
  if (memory) await behavior.update(memory);
  if (res.reveal) await revealDoors(behavior);

  const who = tokenDoc?.name ?? actor?.name ?? user.name;
  // По кнопке в чат идёт только её итог: остальное там уже есть
  const said = check ? show.parts.filter((p) => p.id === check.id) : show.parts;
  if (chat && said.length) {
    const body = [];
    for (const p of said) body.push(`${p.head ? `<div class="bic-head">${esc(p.head)}</div>` : ""}${await enrich(p.html)}`);
    await ChatMessage.create({
      speaker: tokenDoc ? ChatMessage.getSpeaker({ token: tokenDoc }) : { alias: who },
      content: `<div class="burn-inspect-chat"><div class="bic-title"><i class="fa-solid fa-magnifying-glass"></i> ${esc(publicName(sys))}</div>${body.join("")}${show.foot ? `<div class="bic-foot">${esc(show.foot)}</div>` : ""}</div>`
    });
  }

  // Заметка ГМа — только локально у ГМа: шёпот в чате хранится в мире и
  // уходит всем клиентам, прячет его лишь интерфейс.
  if (!isBlank(secret.gmNote)) showGmNote(behavior, who, secret.gmNote);

  if (game.settings.get(MODULE_ID, "inspectGmReport")) {
    const lines = [
      `<div class="bic-title"><i class="fa-solid fa-magnifying-glass"></i> ${LF("ReportHead", { who: esc(who), user: esc(user.name), title: esc(sys.title || behavior.parent.name.replace("🔍 ", "")) })}</div>`
    ];
    for (const c of state.checks) {
      if (!outcomes[c.id] || (check && c !== check)) continue;
      const val = c.id in fresh ? res.valueOf(c) ?? "—" : L("Remembered");
      lines.push(`<div>${esc(checkLabel(c))}: ${val} / ${L("DC")} ${c.dc} — <b>${outcomes[c.id] === OUTCOME.SUCCESS ? L("Success") : L("Failure")}</b></div>`);
    }
    if (res.reveal) lines.push(`<div>${L("DoorRevealed")}</div>`);
    await ChatMessage.create({
      whisper: game.users.filter((u) => u.isGM).map((u) => u.id),
      speaker: { alias: L("BehaviorName") },
      content: `<div class="burn-inspect-chat gm">${lines.join("")}</div>`
    });
  }
}

/** Увиденное — в дневники тех, кто сейчас на этой сцене: остальным плашку не показали. */
async function noteInJournals(behavior, users, parts, tokenDoc = null) {
  const scene = behavior.parent.parent;
  const saw = users.filter((id) => [null, undefined, scene.id].includes(game.users.get(id)?.viewedScene));
  await recordFind(saw, {
    id: `${scene.id}.${behavior.id}`, sceneId: scene.id, scene: scene.navName || scene.name,
    title: publicName(normalizeSystem(behavior.system)), t: Date.now(), parts, sketch: sketchOf(behavior, tokenDoc?._source.level)
  });
}

/** Тайная дверь нашлась: у игроков появляется её значок. */
async function revealDoors(behavior) {
  const doors = wallsOf(behavior).filter(isSecretDoor);
  if (doors.length) {
    await behavior.parent.parent.updateEmbeddedDocuments("Wall", doors.map((w) => ({ _id: w.id, door: CONST.WALL_DOOR_TYPES.DOOR })));
  }
}

/* ═════════════════════════════ Плашка ═════════════════════════════════════ */

function displayShow(data) {
  if (!canvas?.scene || canvas.scene.id !== data.sceneId) return;
  if (data.i18n) {
    data = { ...data, parts: (data.parts ?? []).map((p) => ({ ...p, html: foundry.utils.escapeHTML(L(String(p.html))) })) };
  }
  const more = addsTo(data);
  showPlaque(data);
  if (data.sound && !more) foundry.audio.AudioHelper.play({ src: data.sound, volume: 0.8, autoplay: true, loop: false }, false);
}

function closePlaque() {
  ui_.plaqueSeq++; // и та, что ещё готовится
  const p = ui_.plaque;
  if (!p) return;
  ui_.plaque = null;
  clearTimeout(p.timer);
  if (ui_.label) ui_.label.hidden = false;
  p.el.classList.add("closing");
  setTimeout(() => p.el.remove(), 220);
}

function showNotice(zone, text) {
  return showPlaque({
    sceneId: zone.region.parent.id, regionId: zone.region.id, behaviorId: zone.behavior.id,
    title: "", parts: [{ cls: "bip-notice", html: foundry.utils.escapeHTML(text) }], duration: 3, notice: true
  });
}

/** Итог проверки дописывается в открытую плашку той же зоны, а не открывает её заново. */
const addsTo = (data) => !!data.check && !!ui_.plaque && !ui_.plaque.data.notice && !ui_.plaque.data.gm
  && ui_.plaque.behaviorId === data.behaviorId && ui_.plaque.data.stateId === data.stateId;

/** «Каждый раз заново»: ГМ прежних итогов не помнит, они есть только в самой плашке. */
function joinShow(old, data) {
  const keep = old.parts.filter((p) => p.head && !data.parts.some((x) => x.id === p.id));
  if (!keep.length) return data;
  const have = new Set(keep.map((p) => p.id));
  return { ...data, parts: [...data.parts.filter((p) => p.id === "intro"), ...keep, ...data.parts.filter((p) => p.id !== "intro")],
    acts: (data.acts ?? []).filter((a) => !have.has(a.id)) };
}

async function showPlaque(data) {
  const open = addsTo(data) ? ui_.plaque : null;
  if (open) data = joinShow(open.data, data);
  else closePlaque();
  const seq = ++ui_.plaqueSeq;
  const region = canvas.scene?.regions.get(data.regionId);
  if (!region) return;
  const html = await plaqueHtml(data);
  // Пока текст готовился, открыли другую плашку или сменили сцену
  if (seq !== ui_.plaqueSeq || canvas.scene?.id !== data.sceneId) return;

  const el = open?.el ?? document.createElement("div");
  el.classList.add("burn-inspect-plaque");
  el.classList.toggle("fail", data.outcome === OUTCOME.FAIL);
  el.classList.toggle("gm", !!data.gm);
  el.classList.toggle("notice", !!data.notice);
  el.innerHTML = html;
  dressPictures(el);
  el.querySelector(".bip-close").addEventListener("click", closePlaque);
  el.querySelector('[data-act="all"]')?.addEventListener("click", () => gmShowAll(data));
  el.querySelector('[data-act="edit"]')?.addEventListener("click", () => {
    const b = region.behaviors.get(data.behaviorId);
    if (b) openInspectEditor(b);
  });
  for (const b of el.querySelectorAll("[data-check]")) b.addEventListener("click", (ev) => onCheck(data, b, ev));

  if (open) clearTimeout(open.timer);
  else {
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    overlayRoot().appendChild(el);
  }
  ui_.plaque = { el, regionId: data.regionId, behaviorId: data.behaviorId, data, timer: null };
  positionPlaque();
  void el.offsetWidth; // принудительная раскладка: переход сработает и без rAF
  el.classList.add("open");
  if (ui_.label && ui_.hover?.behavior.id === data.behaviorId) ui_.label.hidden = true;
  // С кнопками плашка ждёт игрока, сама не закрывается
  if (data.duration > 0 && !data.acts?.length) ui_.plaque.timer = setTimeout(closePlaque, data.duration * 1000);
}

/** Кнопка проверки в плашке: бросает тот же токен, которым осматривали. */
function onCheck(data, button, ev) {
  const region = canvas.scene?.regions.get(data.regionId);
  const behavior = region?.behaviors.get(data.behaviorId);
  if (!behavior) return closePlaque();
  const token = ui_.token && !ui_.token.destroyed ? ui_.token : pickToken(regionCenter(region));
  button.disabled = true; // включится, если окно броска закрыли или ответ не пришёл
  inspect({ region, behavior }, null, ev, token, data.acts.find((a) => a.id === button.dataset.check)?.id)
    .catch(onFail).finally(() => setTimeout(() => { button.disabled = false; }, 700));
}

function positionPlaque() {
  const p = ui_.plaque;
  if (!p) return;
  const region = canvas.scene?.regions.get(p.regionId);
  if (!region) return closePlaque();
  const a = anchorsFor(region);
  // В 2D якорь есть всегда; null бывает у внешнего якоря — плашку прячем, а не закрываем.
  p.el.style.visibility = a ? "" : "hidden";
  if (!a) return ui_.anchorFn ? undefined : closePlaque();
  const r = p.el.getBoundingClientRect();
  const { left, top, below } = placePlaque({
    anchorTop: a.top, anchorBottom: a.bottom,
    viewW: window.innerWidth, viewH: window.innerHeight, w: r.width, h: r.height
  });
  p.el.style.left = `${left}px`;
  p.el.style.top = `${top}px`;
  p.el.classList.toggle("below", below);
  const tailX = Math.max(18, Math.min(r.width - 18, a.top.x - left));
  p.el.style.setProperty("--tail-x", `${tailX}px`);
}

/** ГМ показывает текст зоны всем игрокам (как успех/обычный текст). */
function gmShowAll(preview) {
  const behavior = canvas.scene?.regions.get(preview.regionId)?.behaviors.get(preview.behaviorId);
  if (!behavior) return;
  const sys = normalizeSystem(behavior.system);
  const state = statesOf(sys).find((x) => x.id === preview.stateId) ?? statesOf(sys)[0];
  const all = Object.fromEntries(state.checks.map((c) => [c.id, OUTCOME.SUCCESS]));
  sendToAll(behavior, state.id, composeView(state, secretFor(sys, getSecret(sys.textKey), state.id), all));
}

/** Имя для игроков: имя региона может быть подсказкой Мастеру, его не показываем. */
const publicName = ({ title, target }) => title || L([TARGET.WALL, TARGET.DOOR].includes(target.kind) ? `Kind.${target.kind}` : "Thing");

/** Плашка всем игрокам — без подписей «успех» и без кнопок. view — из composeView. */
export function sendToAll(behavior, stateId, view) {
  const sys = normalizeSystem(behavior.system);
  const users = game.users.filter((u) => u.active && !u.isGM).map((u) => u.id);
  if (!users.length) return ui.notifications.warn(L("NoPlayersOnline"));
  const show = {
    sceneId: behavior.parent.parent.id, regionId: behavior.parent.id, behaviorId: behavior.id, title: sys.title,
    parts: viewData(view).parts.map(({ id, html }) => ({ id, cls: "bip-text", html })),
    outcome: OUTCOME.PLAIN, sound: sys.sound, duration: sys.duration
  };
  game.socket.emit(SOCKET, { type: "inspect.show", data: show }, { recipients: users });
  noteInJournals(behavior, users, findParts(stateId, view.parts, withoutSecrets, true)).catch(journalError);
  ui.notifications.info(LF("ShownAll", { title: nameOf(behavior) }));
}

/** Заметка ГМа при осмотре — карточка только на экране ГМа, в мир не пишется. */
async function showGmNote(behavior, who, note) {
  const root = overlayRoot();
  let stack = root.querySelector(".burn-inspect-gmnotes");
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "burn-inspect-gmnotes";
    root.appendChild(stack);
  }
  const el = document.createElement("div");
  el.className = "burn-inspect-gmnote";
  el.dataset.behavior = behavior.id;
  el.innerHTML = `<button type="button" class="bip-close" aria-label="${L("Close")}">×</button>
    <div class="bign-head"><i class="fa-solid fa-user-secret"></i> ${foundry.utils.escapeHTML(LF("NoteHead", { who, title: nameOf(behavior) }))}</div>
    <div class="bign-body">${await enrich(note)}</div>`;
  el.querySelector(".bip-close").addEventListener("click", () => el.remove());
  stack.querySelector(`[data-behavior="${behavior.id}"]`)?.remove(); // та же зона — свежая вместо прежней
  stack.appendChild(el);
  setTimeout(() => el.remove(), 30000);
}

/* ═════════════════════════════ Блик ═══════════════════════════════════════ */

const waiting = new Map(); // зоны, рядом с которыми стоят, но которых ещё не видно: uuid → зона

/** ГМ сообщил: предмет рядом с персонажем блестит (или персонаж отошёл). */
async function onGlint({ behaviorUuid, tokenId, on, near }) {
  waiting.delete(behaviorUuid);
  const behavior = on && typeof behaviorUuid === "string" ? fromUuidSync(behaviorUuid) : null;
  const region = behavior?.parent;
  if (!canvas.ready || !region || region.parent !== canvas.scene) return;
  waiting.set(behaviorUuid, { region, behavior });
  await canvas.tokens.get(tokenId)?.movementAnimationPromise;
  tryGlints();
  if (!near) waiting.delete(behaviorUuid); // прошёл мимо
}

/** Блеснуть всем, что ждёт и уже видно. */
function tryGlints() {
  for (const [uuid, zone] of waiting) {
    if (!fromUuidSync(uuid)) { waiting.delete(uuid); continue; } // зону успели удалить
    if (!targetVisible(zone.behavior) || !pointVisible(regionCenter(zone.region), zone)) continue;
    waiting.delete(uuid);
    playGlint(zone.region);
  }
}

function glintBox(region) {
  const a = anchorsFor(region);
  if (!a) return null;
  const h = Math.abs(a.bottom.y - a.top.y), b = region.bounds;
  return { x: a.top.x, y: Math.min(a.top.y, a.bottom.y), h, w: b.height ? (h * b.width) / b.height : h };
}

function playGlint(region) {
  const box = glintBox(region);
  if (!box) return;
  const cell = canvas.dimensions.size * canvas.stage.scale.x;
  const g = { region, ...makeGlint(box.w, box.h, Math.min(1.5, Math.max(0.55, cell / 110))) };
  ui_.glints.add(g);
  overlayRoot().append(g.el);
  positionGlint(g);
  g.play().then(() => { ui_.glints.delete(g); g.el.remove(); });
}

function positionGlint({ region, el }) {
  const box = glintBox(region);
  el.style.visibility = box ? "" : "hidden";
  if (box) el.style.transform = `translate(${box.x - box.w / 2}px, ${box.y}px)`;
}

/* ═════════════════════════════ Сокет и хуки ═══════════════════════════════ */

/**
 * Сокет модуля. Третий аргумент — id отправителя, его подставляет сервер
 * (handleCustomSocket в dist/server/sockets.mjs), подделать его клиент не может.
 * Пакеты с recipients сервер шлёт только сокетам адресатов.
 */
function onSocket(msg, senderId) {
  // Пока мир грузится, ядро копит пакеты и повторит их, когда всё готово
  if (!game.ready) return;
  if (!msg?.type?.startsWith?.("inspect.")) return;
  if (msg.type === "inspect.request") {
    if (!game.user.isGM) return;
    return void handleRequest(msg, senderId).catch((e) => console.error(`${MODULE_ID} | осмотр (ГМ)`, e));
  }
  if (msg.type === "inspect.show") {
    const from = game.users.get(senderId);
    if (!from?.isGM) return; // показ присылает только ГМ
    return displayShow(msg.data);
  }
  if (msg.type.startsWith("inspect.journal")) return onJournalSocket(msg, senderId);
  if (msg.type === "inspect.glint") {
    if (game.users.get(senderId)?.isGM) onGlint(msg).catch((e) => console.error(`${MODULE_ID} | осмотр: блик`, e));
    return;
  }
  if (msg.type === "inspect.forget") {
    if (game.users.get(senderId)?.isGM) msg.uuids?.forEach?.(forgetLooked);
    return;
  }
  if (msg.type === "inspect.storeChanged" && game.user.isGM) {
    return void loadStore({ force: true }).then(() => {
      foundry.applications.instances.get("burn-inspect-manager")?.refresh();
    }).catch((e) => console.error(`${MODULE_ID} | осмотр: хранилище`, e));
  }
}

/**
 * Открытый API для внешних холстов (мост 3D Canvas из burn-kartograf).
 * Описан в inspect/API.md. Версия интерфейса — apiVersion.
 */
function publicApi() {
  const given = (z) => (z?.region && z?.behavior ? z : null);
  return {
    /** Зона под точкой сцены {x, y} или null (правила hitTest). */
    zoneAt: (point) => hitTest(point),
    /** Зона по региону, поведению, токену или стене, либо null (включена, этаж, «один раз», видимость при point). */
    zoneOf: (target, opts) => zoneOf(target, opts),
    /** То же, что щелчок: предпросмотр ГМа или дальность, бросок, запрос ГМу. */
    inspectZone: async (zone, { point = null, event = null } = {}) => {
      const z = given(zone) ? zoneOf(zone.behavior, { point }) : null;
      if (!z) return false;
      await inspect(z, point ?? regionCenter(z.region), event ?? new PointerEvent("pointerup"));
      return true;
    },
    /** Задать зону под курсором снаружи; класс лупы вешается на element. */
    hover: (zone, { element = null } = {}) => setHover(given(zone), element),
    /** fn(region) → {top:{x,y}, bottom:{x,y}} в пикселях экрана; null — снова 2D. */
    setAnchor: (fn) => {
      ui_.anchorFn = typeof fn === "function" ? fn : null;
      drawHighlight();
      positionLabel();
      if (ui_.plaque) positionPlaque();
    },
    /** Пересчитать подпись и плашку сейчас (звать каждый кадр внешнего холста). */
    reposition: () => {
      positionLabel();
      if (ui_.plaque) positionPlaque();
    },
    closePlaque: () => closePlaque()
  };
}

/** Сбросить память осмотров зоны (или всех зон сцены). */
export async function resetInspectMemory(behavior) {
  if (!game.user.isGM) return;
  // Все зоны сцены: и выключенные, и других этажей
  const list = behavior ? [behavior] : canvas.scene.regions.contents.flatMap((r) => r.behaviors.filter((b) => b.type === BEHAVIOR_TYPE));
  const del = foundry.data.operators.ForcedDeletion.create();
  // За бликом следит активный ГМ, а забыть мог попросить другой
  const uuids = list.map((b) => b.uuid), gms = game.users.filter((u) => u.isGM && u.active && !u.isSelf).map((u) => u.id);
  uuids.forEach(forgetLooked);
  if (gms.length) game.socket.emit(SOCKET, { type: "inspect.forget", uuids }, { recipients: gms });
  for (const b of list) if (b.getFlag(MODULE_ID, FLAG_SEEN)) await b.update({ [`flags.${MODULE_ID}.${FLAG_SEEN}`]: del });
}

Hooks.once("init", () => {
  const Type = defineBehaviorType();
  CONFIG.RegionBehavior.dataModels[BEHAVIOR_TYPE] = Type;
  CONFIG.RegionBehavior.typeIcons[BEHAVIOR_TYPE] = "fa-solid fa-magnifying-glass";

  game.settings.register(MODULE_ID, "inspectGmReport", {
    name: "BURNINSPECT.Settings.GmReport.Name",
    hint: "BURNINSPECT.Settings.GmReport.Hint",
    scope: "world", config: true, type: Boolean, default: true
  });
  // Зоны 1.3.0 переведены (или их не было)
  game.settings.register(MODULE_ID, "inspectMigrated", { scope: "world", config: false, type: Boolean, default: false });
});

// До ready: запрос, пришедший, пока ГМ перезагружает страницу, ядро отдаст сразу
// после загрузки — к этому мигу слушатель уже должен стоять
Hooks.once("setup", () => game.socket.on(SOCKET, onSocket));

Hooks.once("ready", async () => {
  window.addEventListener("pointerdown", onPointerDown, true);
  (game.burnCinema ??= {}).openInspect = () => openInspectManager();
  game.burnCinema.openJournal = () => openJournal();
  game.burnCinema.inspect = {
    apiVersion: 1,
    version: game.modules.get(MODULE_ID)?.version ?? null,
    listZones, resetInspectMemory, sendToAll, BEHAVIOR_TYPE, normalizeSystem, openEditor: openInspectEditor,
    ...publicApi()
  };
  if (canvas?.ready) attachCanvas();
  registerTargetHooks();
  registerGlint();
  if (!game.user.isGM) Hooks.on("sightRefresh", foundry.utils.debounce(() => canvas.ready && tryGlints(), 150));
  if (!game.user.isGM) return;
  try {
    await loadStore();
    // Перевод зон 1.3.0 делает один ГМ.
    if (game.users.activeGM?.id === game.user.id) await migrateLegacyTexts();
  } catch (e) {
    console.error(`${MODULE_ID} | осмотр: хранилище текстов`, e);
    ui.notifications.error(L("StoreError"));
  }
});

/* В штатном окне поведения вместо полей осмотра — кнопка: и тексты, и
 * настройки правятся в окне «Осмотр», половина данных в регионе не лежит. */
Hooks.on("renderRegionBehaviorConfig", (app, element) => {
  const doc = app.document;
  if (doc?.type !== BEHAVIOR_TYPE || !game.user.isGM) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  if (!root || root.querySelector(".burn-inspect-open-editor")) return;
  const set = root.querySelector('[name="system.title"]')?.closest("fieldset");
  for (const f of root.querySelectorAll('[name^="system."]')) f.closest(".form-group")?.remove();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "burn-inspect-open-editor";
  btn.innerHTML = `<i class="fa-solid fa-feather"></i> ${L("Editor.Open")}`;
  btn.addEventListener("click", () => { openInspectEditor(doc); app.close(); });
  const where = set ?? root.querySelector(".window-content") ?? root;
  where.prepend(btn);
});

Hooks.on("canvasReady", () => {
  attachCanvas();
  ui_.hover = null;
  ui_.gfx = null;
  ensureGfx();
});
Hooks.on("canvasTearDown", () => {
  closePlaque();
  waiting.clear();
  ui_.label?.remove();
  ui_.label = null;
  ui_.hoverEl?.classList.remove("burn-inspect-cursor");
  ui_.hoverEl = null;
  if (ui_.hover) {
    ui_.hover = null;
    Hooks.callAll("burnCinema.inspectHover", null);
  }
});
// Память осмотра пишется в поведение региона при каждом осмотре любого игрока:
// подсветку под чужим курсором это снимать не должно
for (const h of ["updateRegionBehavior", "deleteRegionBehavior", "deleteRegion", "updateRegion"]) {
  Hooks.on(h, () => {
    if (!ui_.hover) return;
    if (!zoneOf(ui_.hover.behavior)) return setHover(null);
    drawHighlight();
    drawHoverLabel();
  });
}

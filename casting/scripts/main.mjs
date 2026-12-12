/**
 * Casting Call — Foundry VTT module
 * GM creates scenes (troupes) with roles backed by Actors.
 * Players pick a role and become owner of the linked Actor.
 */

const MODULE_ID = "casting-call";
const SETTING_SCENES = "scenes";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/* -------------------------------------------------------------------------- */
/*  Data helpers                                                              */
/* -------------------------------------------------------------------------- */

function getScenes() {
  return foundry.utils.duplicate(game.settings.get(MODULE_ID, SETTING_SCENES) ?? []);
}

async function setScenes(scenes) {
  return game.settings.set(MODULE_ID, SETTING_SCENES, scenes);
}

function makeId() {
  return foundry.utils.randomID(16);
}

function findScene(scenes, sceneId) {
  return scenes.find(s => s.id === sceneId);
}

function findRole(scene, roleId) {
  return scene?.roles?.find(r => r.id === roleId);
}

async function resolveActor(uuid) {
  if (!uuid) return null;
  try {
    return await fromUuid(uuid);
  } catch (e) {
    return null;
  }
}

/**
 * Забрать у игрока права, выданные ролью. prev — уровень, который был у него
 * до роли: его возвращаем, иначе пропал бы доступ, выданный самим ГМом.
 * Объект ownership пишется целиком: `-=key` для него в v14 не проходит.
 */
async function releaseActorOwnership(actor, userId, prev = null) {
  if (!actor || !userId) return;
  const ownership = foundry.utils.duplicate(actor.ownership ?? {});
  if (!(userId in ownership)) return;
  if (Number.isInteger(prev)) ownership[userId] = prev;
  else delete ownership[userId];
  await actor.update({ ownership }, { diff: false, recursive: false });
}

async function enrichBio(html, actor, { secrets = false } = {}) {
  try {
    return await foundry.applications.ux.TextEditor.implementation.enrichHTML(html, {
      secrets, relativeTo: actor, rollData: actor?.getRollData?.() ?? {}
    });
  } catch (e) {
    WARN("enrichHTML failed:", e);
    return html;
  }
}

/**
 * Название роли из модуля Showstopper, если он стоит. Без заданного названия
 * он ищет его в биографии и обогащает её целиком — дорого, поэтому ответ
 * держим до следующей правки актёра.
 */
const _titles = new WeakMap();
async function getShowstopperTitle(actor) {
  const fn = globalThis.showstopper?.getActorIntroTitle;
  if (!actor || typeof fn !== "function") return undefined;
  const stamp = actor._stats?.modifiedTime ?? null;
  const hit = _titles.get(actor);
  if (hit && stamp !== null && hit.stamp === stamp) return hit.title;
  let title;
  try {
    const v = await fn(actor);
    // приходит кусок HTML: без раскодирования видны «&amp;» и «&nbsp;»
    if (typeof v === "string") title = foundry.utils.unescapeHTML(v.replace(/&nbsp;/g, " ")).trim() || undefined;
  } catch (e) {
    WARN("showstopper.getActorIntroTitle threw:", e);
  }
  _titles.set(actor, { stamp, title });
  return title;
}

/** Название роли: заданное ГМом вручную важнее подсказанного Showstopper. */
async function roleTitle(role, actor) {
  return (role.customName ? null : await getShowstopperTitle(actor)) ?? role.roleName ?? "";
}

const userColor = (userId) => game.users.get(userId)?.color?.css ?? "#888888";

/* -------------------------------------------------------------------------- */
/*  Socket — players ask the GM to mutate scenes for them                     */
/* -------------------------------------------------------------------------- */

const REQUEST_FLAG = "request";
const WARN = (...args) => console.warn(`%c[CastingCall]`, "color:#b88fd8;font-weight:bold", ...args);

/**
 * Player → GM request channel.
 *
 * We avoid game.socket.emit because Foundry's server-side socket middleware
 * silently dropped our module channel messages in v14 (reproduced in testing).
 *
 * Instead, players write a request into their own User flag. ALL clients
 * receive the updateUser hook (this is core Foundry state replication and is
 * guaranteed to work), and the primary GM picks it up and processes it.
 *
 * Players can set their own user flags without GM permission.
 */
async function sendRequest(action, payload) {
  // Без ГМа заявку обработать некому — сказать сразу, а не молчать
  if (!game.users.activeGM) return void ui.notifications.warn(game.i18n.localize("CASTING.NoGM"));
  const request = {
    action,
    payload,
    userId: game.user.id,
    nonce: foundry.utils.randomID(8),
    timestamp: game.time.serverTime
  };
  await game.user.update({ [`flags.${MODULE_ID}.${REQUEST_FLAG}`]: request }); // raw: setFlag валидирует scope
}

async function handleUserUpdate(user, changes) {
  // Only the primary active GM processes requests
  if (!game.user.isActiveGM) return;
  if (!foundry.utils.hasProperty(changes, `flags.${MODULE_ID}.${REQUEST_FLAG}`)) return;
  await processRequest(user);
}

const requestOf = (user) => user.flags?.[MODULE_ID]?.[REQUEST_FLAG];
const clearRequest = (user) => user.update({ [`flags.${MODULE_ID}.${REQUEST_FLAG}`]: foundry.data.operators.ForcedDeletion.create() });

async function processRequest(user) {
  // Заявку берём целиком из документа: в изменениях лежат только поля,
  // которые отличаются от прошлой заявки, если её ещё не стёрли
  const req = foundry.utils.duplicate(requestOf(user) ?? null);
  if (!req?.payload) return;

  if (req.action === "takeRole") {
    await gmTakeRole(req.payload.sceneId, req.payload.roleId, user);
  } else if (req.action === "leaveRole") {
    await gmLeaveRole(req.payload.sceneId, req.payload.roleId, user);
  }

  // Clear the flag so future requests with same content still trigger updates.
  // Если за это время пришла новая заявка, стирать её нельзя.
  if (requestOf(user)?.nonce !== req.nonce) return;
  try {
    await clearRequest(user);
  } catch (e) { /* the user may not be GM-updatable in some edge cases */ }
}

/* -------------------------------------------------------------------------- */
/*  GM-side mutations (ownership + state)                                     */
/* -------------------------------------------------------------------------- */

/**
 * Взять/отпустить роль — строго по одной. Раньше две одновременные заявки
 * читали один снимок сцен: вторая запись затирала takenBy первой, а права
 * на актёра у первого игрока оставались. Сцены перед записью перечитываются,
 * чтобы не затереть правку ГМа, сделанную, пока шли обновления актёров.
 */
let _queue = Promise.resolve();
function serial(fn) {
  const p = _queue.then(fn, fn);
  _queue = p.catch((e) => WARN("request failed:", e));
  return p;
}

/**
 * Записать takenBy поверх свежего снимка сцен.
 * changes: [[roleId, userId|null, уровень прав игрока до роли]].
 */
async function writeTaken(changes) {
  const scenes = getScenes();
  for (const s of scenes) for (const r of s.roles ?? []) {
    for (const [id, who, prev] of changes) if (r.id === id) Object.assign(r, { takenBy: who, prevLevel: prev ?? null });
  }
  await setScenes(scenes);
}

/**
 * Правка сценок ГМом — в той же очереди и поверх свежего снимка: пока открыт
 * диалог, игроки разбирают роли, и запись старого снимка стёрла бы их выбор.
 * fn — без await; вернула false — писать нечего.
 */
const mutateScenes = (fn) => serial(async () => {
  const scenes = getScenes();
  if (fn(scenes) !== false) await setScenes(scenes);
});

/** Освободить занятые роли сценки (все или перечисленные) и вернуть права. */
const releaseRoles = (sceneId, roleIds = null) => serial(async () => {
  const roles = findScene(getScenes(), sceneId)?.roles.filter(r => r.takenBy && (!roleIds || roleIds.includes(r.id))) ?? [];
  for (const r of roles) await releaseActorOwnership(await resolveActor(r.actorUuid), r.takenBy, r.prevLevel);
  if (roles.length) await writeTaken(roles.map(r => [r.id, null]));
});

const gmTakeRole = (sceneId, roleId, user) => serial(() => takeRole(sceneId, roleId, user));
const gmLeaveRole = (sceneId, roleId, user) => serial(() => leaveRole(sceneId, roleId, user));

async function takeRole(sceneId, roleId, user) {
  const scenes = getScenes();
  const scene = findScene(scenes, sceneId);
  const role = findRole(scene, roleId);
  if (!scene || !role) {
    WARN("gmTakeRole: scene or role not found", { sceneId, roleId });
    return;
  }

  // Игрок берёт роль только в активной сцене: иначе заявкой из консоли
  // можно было получить права на любого актёра из черновой сцены ГМа.
  if (!user.isGM && !scene.isActive) {
    WARN("gmTakeRole: scene is not active", { sceneId, user: user.name });
    return;
  }

  // Already taken by someone else? Block.
  if (role.takenBy && role.takenBy !== user.id) return;

  const actor = await resolveActor(role.actorUuid);
  if (!actor) {
    WARN("gmTakeRole: actor not resolved", role.actorUuid);
    return;
  }

  // One player — one role. Release any other roles this user already holds
  // across all scenes before taking the new one.
  const changes = [];
  for (const s of scenes) {
    for (const r of s.roles) {
      if (r.id === roleId) continue;
      if (r.takenBy !== user.id) continue;
      const prevActor = await resolveActor(r.actorUuid);
      if (prevActor) {
        await releaseActorOwnership(prevActor, user.id, r.prevLevel);
      }
      changes.push([r.id, null]);
    }
  }

  // Grant ownership: set OWNER for this user
  const ownership = foundry.utils.duplicate(actor.ownership ?? {});
  const prev = role.takenBy === user.id ? role.prevLevel : ownership[user.id];
  ownership[user.id] = CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
  await actor.update({ ownership });

  changes.push([roleId, user.id, prev]);
  await writeTaken(changes);
}

async function leaveRole(sceneId, roleId, user) {
  const scenes = getScenes();
  const scene = findScene(scenes, sceneId);
  const role = findRole(scene, roleId);
  if (!scene || !role) return;

  // Player can only leave their own role; GM can release any
  if (!user.isGM && role.takenBy !== user.id) return;

  const actor = await resolveActor(role.actorUuid);
  if (actor && role.takenBy) {
    await releaseActorOwnership(actor, role.takenBy, role.prevLevel);
  }

  await writeTaken([[roleId, null]]);
}

/* -------------------------------------------------------------------------- */
/*  Refresh helpers                                                           */
/* -------------------------------------------------------------------------- */

function refreshAllOpenApps() {
  for (const app of [_manager, _picker]) if (app?.rendered) app.render();
}

// По одному окну каждого вида: повторный щелчок поднимает открытое,
// а не заменяет его новым с потерей выбора и места на экране
let _manager = null, _picker = null;
function openCastingApp(sceneId = null) {
  const app = game.user.isGM ? (_manager ??= new SceneManagerApp()) : (_picker ??= new ScenePickerApp());
  if (sceneId && app.selectedSceneId !== sceneId) {
    app.selectedSceneId = sceneId;
    app.selectedRoleId = null;
  }
  return app.render({ force: true });
}

/** Open an image in a popout viewer. */
function openImagePopout(src, title) {
  if (!src) return;
  new foundry.applications.apps.ImagePopout({ src, window: { title: title || "" } }).render({ force: true });
}

/* -------------------------------------------------------------------------- */
/*  Scene Manager (GM)                                                        */
/* -------------------------------------------------------------------------- */

class SceneManagerApp extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "casting-call-manager",
    classes: ["casting-call", "manager"],
    tag: "div",
    window: {
      title: "CASTING.ManagerTitle",
      icon: "fas fa-masks-theater",
      resizable: true
    },
    position: { width: 900, height: 640 },
    actions: {
      newScene: SceneManagerApp.#onNewScene,
      openScene: SceneManagerApp.#onOpenScene,
      renameScene: SceneManagerApp.#onRenameScene,
      deleteScene: SceneManagerApp.#onDeleteScene,
      toggleActive: SceneManagerApp.#onToggleActive,
      releaseAll:   SceneManagerApp.#onReleaseAll
    }
  };

  static PARTS = {
    main: { template: "modules/burn-cinema/casting/templates/manager.hbs", scrollable: [".roles-list"] }
  };

  /** @type {string|null} currently selected scene id */
  selectedSceneId = null;
  /** @type {string|null} currently selected role id (right pane shows its actor) */
  selectedRoleId = null;

  async _prepareContext(_options) {
    const scenes = getScenes();
    if (!findScene(scenes, this.selectedSceneId)) {
      this.selectedSceneId = scenes[0]?.id ?? null;
      this.selectedRoleId = null;
    }
    const scene = findScene(scenes, this.selectedSceneId) ?? null;

    const roles = [];
    if (scene) {
      for (const role of scene.roles) {
        const actor = await resolveActor(role.actorUuid);
        role.roleName = await roleTitle(role, actor);
        roles.push({
          id: role.id,
          roleName: role.roleName || "",
          actorName: actor?.name ?? game.i18n.localize("CASTING.ActorNotFound"),
          actorImg: actor?.img ?? "icons/svg/mystery-man.svg",
          actorFound: !!actor,
          takenByName: role.takenBy ? (game.users.get(role.takenBy)?.name ?? "?") : null,
          takenByColor: role.takenBy ? userColor(role.takenBy) : null,
          isSelected: role.id === this.selectedRoleId
        });
      }
    }

    let rightPane = { isEmpty: true, isMissing: false };
    if (scene && this.selectedRoleId) {
      const role = findRole(scene, this.selectedRoleId);
      if (role) {
        const actor = await resolveActor(role.actorUuid);
        if (actor) {
          const bio = actor.system?.details?.biography?.value
                   ?? actor.system?.biography
                   ?? "";
          const enriched = bio
            ? await enrichBio(bio, actor, { secrets: true })
            : `<p class="empty">${game.i18n.localize("CASTING.NoBiography")}</p>`;
          rightPane = {
            isEmpty: false,
            isMissing: false,
            roleId: role.id,
            roleName: role.roleName || "",
            actorName: actor.name,
            actorImg: actor.img,
            actorUuid: actor.uuid,
            biography: enriched,
            takenByName: role.takenBy ? (game.users.get(role.takenBy)?.name ?? "?") : null,
            takenByColor: role.takenBy ? userColor(role.takenBy) : null
          };
        } else {
          rightPane = { isEmpty: false, isMissing: true, roleId: role.id };
        }
      }
    }

    return {
      scenes: scenes.map(s => ({
        id: s.id,
        name: s.name,
        isActive: !!s.isActive,
        isSelected: s.id === this.selectedSceneId,
        roleCount: s.roles.length,
        takenCount: s.roles.filter(r => r.takenBy).length
      })),
      hasScenes: scenes.length > 0,
      scene,
      roles,
      rightPane
    };
  }

  _onRender(_context, _options) {
    const root = this.element;

    // Restore biography scroll position only if we're still showing the same role
    // (so switching to a different role naturally starts at the top).
    const scrollEl = root.querySelector(".cc-right-scroll");
    if (scrollEl && this._savedScrollFor === this.selectedRoleId && this._savedScrollTop != null) {
      scrollEl.scrollTop = this._savedScrollTop;
    }
    // Track scrolling so we can restore on the next render
    if (scrollEl) {
      scrollEl.addEventListener("scroll", () => {
        this._savedScrollFor = this.selectedRoleId;
        this._savedScrollTop = scrollEl.scrollTop;
      }, { passive: true });
    }

    // Click role card
    root.querySelectorAll("[data-role-id]").forEach(el => {
      el.addEventListener("click", ev => {
        if (ev.target.closest("[data-action]")) return; // let action buttons handle
        this.selectedRoleId = el.dataset.roleId;
        this.render();
      });
    });

    // Big portrait in the right pane → open image popout
    const bigPortrait = root.querySelector("img.cc-actor-portrait-big");
    if (bigPortrait) {
      bigPortrait.addEventListener("click", () => {
        openImagePopout(bigPortrait.getAttribute("src"), bigPortrait.dataset.imgName);
      });
    }

    // Раскрыть секрет биографии отсюда нельзя — не показывать кнопку
    root.querySelectorAll(".cc-bio secret-block").forEach(b => { b.revealable = false; });

    // Drop zone for adding Actors to scene
    const dropZone = root.querySelector(".roles-list");
    if (dropZone) {
      dropZone.addEventListener("dragover", ev => {
        ev.preventDefault();
        dropZone.classList.add("drag-over");
      });
      dropZone.addEventListener("dragleave", () => {
        dropZone.classList.remove("drag-over");
      });
      dropZone.addEventListener("drop", async ev => {
        ev.preventDefault();
        dropZone.classList.remove("drag-over");
        await this._handleActorDrop(ev);
      });
    }

    // Per-role action buttons (rename, remove)
    root.querySelectorAll("[data-role-action]").forEach(btn => {
      btn.addEventListener("click", async ev => {
        ev.stopPropagation();
        const action = btn.dataset.roleAction;
        const roleId = btn.closest("[data-role-id]")?.dataset.roleId;
        if (!roleId) return;
        if (action === "edit") await this._editRoleName(roleId);
        else if (action === "remove") await this._removeRole(roleId);
        else if (action === "release") await this._releaseRole(roleId);
      });
    });
  }

  async _handleActorDrop(ev) {
    let data;
    try { data = JSON.parse(ev.dataTransfer.getData("text/plain")); }
    catch (e) { return; }
    if (data?.type !== "Actor") return;

    const sceneId = this.selectedSceneId;
    let actor = await resolveActor(data.uuid);
    if (!actor || !sceneId) return;
    // Права на актёра из сборника игроку не выдать — роль получает его копия в мире
    if (actor.pack) actor = await game.actors.importFromCompendium(game.packs.get(actor.pack), actor.id);
    if (!actor) return;

    // Prefer Showstopper's intro title; fall back to the actor name
    const role = { id: makeId(), actorUuid: actor.uuid, roleName: (await getShowstopperTitle(actor)) ?? actor.name, takenBy: null };
    await mutateScenes(scenes => {
      const scene = findScene(scenes, sceneId);
      if (!scene) return false;
      scene.roles.push(role);
    });
  }

  async _editRoleName(roleId) {
    const sceneId = this.selectedSceneId;
    const role = findRole(findScene(getScenes(), sceneId), roleId);
    if (!role) return;
    const before = await roleTitle(role, await resolveActor(role.actorUuid));

    const newName = await DialogV2.prompt({
      window: { title: game.i18n.localize("CASTING.RoleName") },
      content: `<input type="text" name="rn" value="${foundry.utils.escapeHTML(before)}" placeholder="${game.i18n.localize("CASTING.RoleNamePlaceholder")}" style="width:100%;" autofocus />`,
      ok: {
        label: game.i18n.localize("CASTING.SaveAndClose"),
        callback: (_ev, button) => button.form.elements.rn.value
      }
    }).catch(() => null);

    if (typeof newName !== "string" || newName === before) return;
    await mutateScenes(scenes => {
      const r = findRole(findScene(scenes, sceneId), roleId);
      if (!r) return false;
      r.roleName = newName;
      r.customName = !!newName.trim(); // пустое — снова брать из Showstopper
    });
  }

  async _removeRole(roleId) {
    const sceneId = this.selectedSceneId;
    const role = findRole(findScene(getScenes(), sceneId), roleId);
    if (!role) return;

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("CASTING.RemoveRole") },
      content: `<p>${game.i18n.format("CASTING.RemoveRoleConfirm", { name: foundry.utils.escapeHTML(role.roleName || "") })}</p>`
    }).catch(() => false);
    if (!confirmed) return;

    if (this.selectedRoleId === roleId) this.selectedRoleId = null;
    await releaseRoles(sceneId, [roleId]); // If taken, release ownership first
    await mutateScenes(scenes => {
      const scene = findScene(scenes, sceneId);
      if (!scene) return false;
      scene.roles = scene.roles.filter(r => r.id !== roleId);
    });
  }

  async _releaseRole(roleId) {
    await releaseRoles(this.selectedSceneId, [roleId]);
  }

  /* ----------------------------- static actions ----------------------------- */

  static async #onNewScene(_event, _target) {
    const name = await DialogV2.prompt({
      window: { title: game.i18n.localize("CASTING.NewScene") },
      content: `<input type="text" name="n" placeholder="${game.i18n.localize("CASTING.SceneNamePlaceholder")}" style="width:100%;" autofocus />`,
      ok: {
        label: game.i18n.localize("CASTING.SaveAndClose"),
        callback: (_ev, button) => button.form.elements.n.value
      }
    }).catch(() => null);
    if (!name) return;

    const newScene = { id: makeId(), name, isActive: false, roles: [] };
    await mutateScenes(scenes => { scenes.push(newScene); });
    this.selectedSceneId = newScene.id;
    this.selectedRoleId = null;
    this.render();
  }

  static async #onOpenScene(event, target) {
    const id = target.dataset.sceneId;
    this.selectedSceneId = id;
    this.selectedRoleId = null;
    this.render();
  }

  static async #onRenameScene(event, target) {
    event.stopPropagation();
    const id = target.dataset.sceneId;
    const scene = findScene(getScenes(), id);
    if (!scene) return;

    const newName = await DialogV2.prompt({
      window: { title: game.i18n.localize("CASTING.RenameScene") },
      content: `<input type="text" name="n" value="${foundry.utils.escapeHTML(scene.name)}" style="width:100%;" autofocus />`,
      ok: {
        label: game.i18n.localize("CASTING.SaveAndClose"),
        callback: (_ev, button) => button.form.elements.n.value
      }
    }).catch(() => null);
    if (!newName) return;
    await mutateScenes(scenes => {
      const s = findScene(scenes, id);
      if (!s) return false;
      s.name = newName;
    });
  }

  static async #onDeleteScene(event, target) {
    event.stopPropagation();
    const id = target.dataset.sceneId;
    const scene = findScene(getScenes(), id);
    if (!scene) return;

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("CASTING.DeleteScene") },
      content: `<p>${game.i18n.format("CASTING.DeleteSceneConfirm", { name: foundry.utils.escapeHTML(scene.name) })}</p>`
    }).catch(() => false);
    if (!confirmed) return;

    await releaseRoles(id); // Release all taken roles' ownership first
    await mutateScenes(scenes => {
      const i = scenes.findIndex(s => s.id === id);
      if (i < 0) return false;
      scenes.splice(i, 1);
    });
  }

  static async #onToggleActive(event, target) {
    event.stopPropagation();
    const id = target.dataset.sceneId;
    await mutateScenes(scenes => {
      const scene = findScene(scenes, id);
      if (!scene) return false;
      scene.isActive = !scene.isActive;
    });
  }

  static async #onReleaseAll(event, target) {
    event.stopPropagation();
    const id = target.dataset.sceneId;
    const scene = findScene(getScenes(), id);
    if (!scene) return;

    const takenRoles = scene.roles.filter(r => r.takenBy);
    if (!takenRoles.length) {
      ui.notifications?.info(game.i18n.localize("CASTING.NothingToRelease"));
      return;
    }

    const confirmed = await DialogV2.confirm({
      window: { title: game.i18n.localize("CASTING.ReleaseAll") },
      content: `<p>${game.i18n.format("CASTING.ReleaseAllConfirm", { count: takenRoles.length })}</p>`
    }).catch(() => false);
    if (!confirmed) return;

    await releaseRoles(id);
  }
}

/* -------------------------------------------------------------------------- */
/*  Player Picker (read-only-ish view for players)                            */
/* -------------------------------------------------------------------------- */

class ScenePickerApp extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "casting-call-picker",
    classes: ["casting-call", "picker"],
    tag: "div",
    window: {
      title: "CASTING.ManagerTitle",
      icon: "fas fa-masks-theater",
      resizable: true
    },
    position: { width: 820, height: 600 },
    actions: {
      openScene: ScenePickerApp.#onOpenScene,
      takeRole: ScenePickerApp.#onTakeRole,
      leaveRole: ScenePickerApp.#onLeaveRole
    }
  };

  static PARTS = {
    main: { template: "modules/burn-cinema/casting/templates/picker.hbs", scrollable: [".roles-list"] }
  };

  selectedSceneId = null;
  selectedRoleId = null;

  async _prepareContext(_options) {
    const allScenes = getScenes();
    const scenes = allScenes.filter(s => s.isActive);

    if (!this.selectedSceneId || !scenes.find(s => s.id === this.selectedSceneId)) {
      this.selectedSceneId = scenes[0]?.id ?? null;
      this.selectedRoleId = null;
    }
    const scene = findScene(scenes, this.selectedSceneId) ?? null;

    const roles = [];
    if (scene) {
      for (const role of scene.roles) {
        const actor = await resolveActor(role.actorUuid);
        const isMine = role.takenBy === game.user.id;
        const isTakenByOther = role.takenBy && !isMine;
        roles.push({
          id: role.id,
          roleName: await roleTitle(role, actor),
          actorName: actor?.name ?? game.i18n.localize("CASTING.ActorNotFound"),
          actorImg: actor?.img ?? "icons/svg/mystery-man.svg",
          isTakenByOther,
          isMine,
          takenByName: role.takenBy ? (game.users.get(role.takenBy)?.name ?? "?") : null,
          takenByColor: role.takenBy ? userColor(role.takenBy) : null,
          isSelected: role.id === this.selectedRoleId
        });
      }
    }

    let rightPane = { isEmpty: true, isMissing: false };
    if (scene && this.selectedRoleId) {
      const role = findRole(scene, this.selectedRoleId);
      if (role) {
        const actor = await resolveActor(role.actorUuid);
        if (actor) {
          const bio = actor.system?.details?.biography?.value
                   ?? actor.system?.biography
                   ?? "";
          const enriched = bio
            ? await enrichBio(bio, actor)
            : `<p class="empty">${game.i18n.localize("CASTING.NoBiography")}</p>`;
          const isMine = role.takenBy === game.user.id;
          const isTakenByOther = !!(role.takenBy && !isMine);
          rightPane = {
            isEmpty: false,
            isMissing: false,
            roleId: role.id,
            roleName: await roleTitle(role, actor),
            actorName: actor.name,
            actorImg: actor.img,
            biography: enriched,
            takenByName: role.takenBy ? (game.users.get(role.takenBy)?.name ?? "?") : null,
            takenByColor: role.takenBy ? userColor(role.takenBy) : null,
            canTake: !role.takenBy,
            canLeave: isMine,
            isTakenByOther
          };
        } else {
          rightPane = { isEmpty: false, isMissing: true };
        }
      }
    }

    return {
      scenes: scenes.map(s => ({
        id: s.id,
        name: s.name,
        isSelected: s.id === this.selectedSceneId
      })),
      hasScenes: scenes.length > 0,
      hasMultipleScenes: scenes.length > 1,
      scene,
      roles,
      rightPane
    };
  }

  _onRender(_context, _options) {
    const root = this.element;

    // Restore biography scroll position only if we're still showing the same role
    // (so switching to a different role naturally starts at the top).
    const scrollEl = root.querySelector(".cc-right-scroll");
    if (scrollEl && this._savedScrollFor === this.selectedRoleId && this._savedScrollTop != null) {
      scrollEl.scrollTop = this._savedScrollTop;
    }
    if (scrollEl) {
      scrollEl.addEventListener("scroll", () => {
        this._savedScrollFor = this.selectedRoleId;
        this._savedScrollTop = scrollEl.scrollTop;
      }, { passive: true });
    }

    root.querySelectorAll("[data-role-id]").forEach(el => {
      el.addEventListener("click", ev => {
        if (ev.target.closest("[data-action]")) return;
        if (el.tagName === "BUTTON") return; // buttons handled by data-action
        this.selectedRoleId = el.dataset.roleId;
        this.render();
      });
    });

    // Big portrait in the right pane → open image popout
    const bigPortrait = root.querySelector("img.cc-actor-portrait-big");
    if (bigPortrait) {
      bigPortrait.addEventListener("click", () => {
        openImagePopout(bigPortrait.getAttribute("src"), bigPortrait.dataset.imgName);
      });
    }
  }

  static async #onOpenScene(_event, target) {
    this.selectedSceneId = target.dataset.sceneId;
    this.selectedRoleId = null;
    this.render();
  }

  static async #onTakeRole(_event, target) {
    const roleId = target.dataset.roleId;
    const sceneId = this.selectedSceneId; // пока открыт вопрос, ГМ может сменить сценку
    if (!roleId || !sceneId) return;

    // Client-side guard so player sees feedback immediately
    const scenes = getScenes();
    const scene = findScene(scenes, sceneId);
    const role = findRole(scene, roleId);
    if (role?.takenBy && role.takenBy !== game.user.id) {
      ui.notifications?.warn(game.i18n.localize("CASTING.CannotTake"));
      return;
    }

    // Если у игрока уже есть другая роль — спросить подтверждение
    if (!game.user.isGM) {
      let currentRoleName = null;
      outer: for (const s of scenes) {
        for (const r of s.roles) {
          if (r.takenBy === game.user.id && r.id !== roleId) {
            currentRoleName = r.roleName || "?";
            break outer;
          }
        }
      }
      if (currentRoleName !== null) {
        const ok = await DialogV2.confirm({
          window: { title: game.i18n.localize("CASTING.SwitchRoleTitle") },
          content: `<p>${game.i18n.format("CASTING.SwitchRoleConfirm", { name: foundry.utils.escapeHTML(currentRoleName) })}</p>`
        }).catch(() => false);
        if (!ok) return;
      }
    }

    if (game.user.isGM) {
      await gmTakeRole(sceneId, roleId, game.user);
    } else {
      await sendRequest("takeRole", { sceneId, roleId });
    }
  }

  static async #onLeaveRole(_event, target) {
    const roleId = target.dataset.roleId;
    if (!roleId || !this.selectedSceneId) return;
    if (game.user.isGM) {
      await gmLeaveRole(this.selectedSceneId, roleId, game.user);
    } else {
      await sendRequest("leaveRole", { sceneId: this.selectedSceneId, roleId });
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Hooks                                                                     */
/* -------------------------------------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING_SCENES, {
    name: "Scenes data",
    scope: "world",
    config: false,
    type: Array,
    default: [],
    onChange: onScenesChanged
  });
});

Hooks.once("ready", () => {
  // Player → GM request channel via user flag updates.
  // (See sendRequest() for rationale on why we don't use game.socket.emit.)
  Hooks.on("updateUser", (user, changes) => {
    handleUserUpdate(user, changes).catch(err => {
      WARN("handleUserUpdate error:", err);
    });
  });

  // For players: if a scene is already active when they log in, open the picker
  // immediately so they see what's going on. We snapshot afterwards so the
  // updateSetting hook doesn't re-trigger autoopen for the same scene.
  if (!game.user.isGM) {
    const active = getScenes().find(s => s.isActive);
    if (active) openCastingApp(active.id);
  }
  refreshActiveSnapshot();

  // Заявки, пришедшие, пока ГМ перезагружал страницу: свежие выполнить, старые стереть
  if (game.user.isActiveGM) for (const user of game.users) {
    const req = requestOf(user);
    if (!req) continue;
    const fresh = game.time.serverTime - (req.timestamp ?? 0) < 120_000;
    (fresh ? processRequest(user) : clearRequest(user)).catch(err => WARN("pending request:", err));
  }

  // Expose API
  (game.burnCinema ??= {}).casting = { // бывший game.modules.get("casting-call").api
    openManager: () => openCastingApp(),
    openScene: (sceneName) => {
      const scenes = getScenes();
      const scene = scenes.find(s => s.name === sceneName || s.id === sceneName);
      if (!scene) {
        ui.notifications?.warn(`Casting Call: scene "${sceneName}" not found`);
        return;
      }
      openCastingApp(scene.id);
    }
  };
});

/** Сценки изменились — у любого клиента, в том числе при самой первой записи. */
function onScenesChanged() {
  if (!game.ready) return;
  maybeAutoOpenPicker();
  refreshAllOpenApps();
  // Без BurnHub кнопка игрока на панели слоёв видна, только пока есть активная сценка
  if (!game.user.isGM && !game.modules.get("burnhub")?.active) ui.controls?.render({ reset: true });
}

/* -------------------------------------------------------------------------- */
/*  Scene Controls — button inside the Token Controls category                */
/*  GM: always visible. Players: visible only when at least one scene is      */
/*  active, so closed pickers can be reopened.                                */
/* -------------------------------------------------------------------------- */

Hooks.on("getSceneControlButtons", (controls) => {
  if (game.modules.get("burnhub")?.active) return; // с BurnHub кнопка в папке 🔥 Burn
  // без BurnHub — своя кнопка (как раньше: ГМ всегда, игроки — если есть активная сцена)
  if (!game.user.isGM) {
    const hasActive = getScenes().some(s => s.isActive);
    if (!hasActive) return;
  }

  const tool = {
    name: `${MODULE_ID}-open`,
    title: "CASTING.OpenManager",
    icon: "fas fa-masks-theater",
    button: true,
    visible: true,
    onChange: () => game.burnCinema.casting.openManager()
  };

  if (controls.tokens?.tools) controls.tokens.tools[tool.name] = tool;
});

/* -------------------------------------------------------------------------- */
/*  Player auto-open: when a scene becomes active, open the picker            */
/* -------------------------------------------------------------------------- */

/**
 * Track which scene IDs were active at the start of this session so we don't
 * re-open the picker on first render for scenes that were already active.
 * Auto-open should only fire on a transition: inactive → active.
 */
let _activeSceneSnapshot = new Set();

function refreshActiveSnapshot() {
  _activeSceneSnapshot = new Set(getScenes().filter(s => s.isActive).map(s => s.id));
}

function maybeAutoOpenPicker() {
  if (game.user.isGM) return;
  const scenes = getScenes();
  const nowActive = scenes.filter(s => s.isActive);
  const newlyActivated = nowActive.find(s => !_activeSceneSnapshot.has(s.id));
  refreshActiveSnapshot();
  if (newlyActivated) openCastingApp(newlyActivated.id);
}

// ─── Экспорт для картотеки Cinema (scripts/catalog.js) ───
Hooks.once("ready", () => {
  (game.burnCinema ??= {}).openCasting = () => game.burnCinema.casting.openManager();
});

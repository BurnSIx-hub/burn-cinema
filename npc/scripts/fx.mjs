/**
 * 🃏 Карточки NPC — показ полученной карточки и осмотр с оборотом.
 *
 * Карточка (любая: чеканная или плоская) кладётся в обёртку-«монету»:
 * лицо, рубашка и оборот с текстом ГМа — отдельные грани в 3D.
 *
 * Грабли 3D в Chrome:
 *  - opacity < 1, filter, mix-blend-mode и overflow на элементе с
 *    preserve-3d сплющивают его (рубашку закрывает кромка, оборот
 *    показывает зеркальное лицо). Прозрачность — только у плоских обёрток.
 *  - масштаб — через zoom, а не scale(): иначе слой рисуется в 300 px
 *    и растягивается, текст мылится.
 */

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

/** Масштаб крупной карточки: влезает в экран, но не больше 1.75. */
export function fxScale(win = window) {
  return Math.max(0.6, Math.min(1.75, win.innerHeight * 0.68 / 384, win.innerWidth * 0.42 / 300));
}

/** Свет рамки и блик — на карточке, поворот — на обёртке. */
function setTilt(cardEl, wrap, nx, ny) {
  const s = cardEl.style;
  s.setProperty("--wl", Math.max(0, -nx * 1.3).toFixed(3));
  s.setProperty("--wr", Math.max(0, nx * 1.3).toFixed(3));
  s.setProperty("--wu", Math.max(0, -ny * 1.3).toFixed(3));
  s.setProperty("--wd", Math.max(0, ny * 1.3).toFixed(3));
  s.setProperty("--gx", (50 + nx * 45).toFixed(1) + "%");
  s.setProperty("--gy", (45 + ny * 45).toFixed(1) + "%");
  wrap.style.setProperty("--ry", (nx * 14).toFixed(2) + "deg");
  wrap.style.setProperty("--rx", (-ny * 14).toFixed(2) + "deg");
}

function tiltFromEvent(e, box, k) {
  const r = box.getBoundingClientRect();
  return [clamp1((e.clientX - r.left) / r.width * 2 - 1) * k, clamp1((e.clientY - r.top) / r.height * 2 - 1) * k];
}

/** Alt + колёсико — крупнее или мельче. */
function wheelZoom(ov, scaleEl) {
  let z = 1;
  const base = Number(scaleEl.style.getPropertyValue("--rs")) || 1;
  ov.addEventListener("wheel", (e) => {
    if (!e.altKey) return;
    e.preventDefault();
    z = Math.min(2, Math.max(0.5, z - e.deltaY * 0.001));
    scaleEl.style.setProperty("--rs", String(base * z));
  }, { passive: false });
}

/* ───────────────────────────── частицы ───────────────────────────── */

function makeFx(canvas) {
  const ctx = canvas.getContext("2d");
  const P = [];
  let raf = 0, last = performance.now(), alive = true;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const resize = () => { canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  resize();
  addEventListener("resize", resize);
  // Мягкая светящаяся точка — заранее нарисованный спрайт
  const sprite = (rgb) => {
    const c = document.createElement("canvas"); c.width = c.height = 64;
    const g = c.getContext("2d");
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(0.25, `rgba(${rgb},.55)`); gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return c;
  };
  const SPR = { gold: sprite("255,214,130"), white: sprite("255,250,235"), blue: sprite("170,200,255"), rose: sprite("255,170,210") };
  const api = {
    spark(x, y, n, power = 1) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, v = (180 + Math.random() * 620) * power;
        P.push({ k: "spark", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120, life: 0, max: 0.7 + Math.random() * 0.9, w: 1 + Math.random() * 2.2, hot: Math.random() < 0.35 });
      }
    },
    glitter(x, y, n, spread = 30) {
      if (document.hidden) return; // в скрытой вкладке кадров нет — частицы только копились бы
      for (let i = 0; i < n; i++) P.push({
        k: "dot", x: x + (Math.random() - 0.5) * spread, y: y + (Math.random() - 0.5) * spread,
        vx: (Math.random() - 0.5) * 60, vy: (Math.random() - 0.5) * 60 - 20,
        life: 0, max: 0.5 + Math.random() * 0.8, r: 3 + Math.random() * 7, spr: Math.random() < 0.3 ? SPR.white : SPR.gold, g: 30,
      });
    },
    ring(x, y, max = 420, w = 10, color = "255,220,150") { P.push({ k: "ring", x, y, life: 0, max: 0.75, R: max, w, color }); },
    dust(n) {
      if (document.hidden) return;
      for (let i = 0; i < n; i++) P.push({
        k: "dot", x: Math.random() * innerWidth, y: innerHeight * (0.25 + Math.random() * 0.85),
        vx: (Math.random() - 0.5) * 14, vy: -12 - Math.random() * 30,
        life: 0, max: 4 + Math.random() * 6, r: 2 + Math.random() * 6, spr: [SPR.gold, SPR.gold, SPR.blue, SPR.rose][i % 4], g: -2, fadeIn: true,
      });
    },
    stop() { alive = false; cancelAnimationFrame(raf); removeEventListener("resize", resize); },
  };
  const tick = (now) => {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalCompositeOperation = "lighter";
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i]; p.life += dt;
      const t = p.life / p.max;
      if (t >= 1) { P.splice(i, 1); continue; }
      if (p.k === "spark") {
        p.vx *= 0.985; p.vy = p.vy * 0.985 + 520 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
        const a = (1 - t) * (1 - t), k = 0.035;
        ctx.strokeStyle = p.hot ? `rgba(255,250,230,${a})` : `rgba(255,${180 + 50 * (1 - t) | 0},${90 * (1 - t) | 0},${a})`;
        ctx.lineWidth = p.w * (1 - t * 0.6); ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * k, p.y - p.vy * k); ctx.stroke();
      } else if (p.k === "dot") {
        p.vx *= 0.99; p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt;
        const a = p.fadeIn ? Math.sin(Math.PI * t) * 0.8 : (1 - t);
        const r = p.r * (p.fadeIn ? 1 : 1 - t * 0.5);
        ctx.globalAlpha = a; ctx.drawImage(p.spr, p.x - r * 2, p.y - r * 2, r * 4, r * 4); ctx.globalAlpha = 1;
      } else if (p.k === "ring") {
        const e = 1 - Math.pow(1 - t, 3);
        ctx.strokeStyle = `rgba(${p.color},${(1 - t) * 0.8})`; ctx.lineWidth = p.w * (1 - t) + 0.5;
        ctx.beginPath(); ctx.ellipse(p.x, p.y, p.R * e, p.R * e * 0.92, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return api;
}

/* ───────────────────────────── грани ───────────────────────────── */

/**
 * opts: { html — разметка лица, back — рубашка, info — фон оборота,
 *         metal, labels: { revealHint, inspectHint, loreEmpty } }
 */
function backFace(opts) {
  return '<img class="npc-fx-back" src="' + esc(opts.back) + '" alt="" draggable="false">';
}

function infoFace(card, opts) {
  const lore = String(card.lore ?? "").trim();
  return '<div class="npc-fx-info" data-metal="' + esc(opts.metal) + '">'
    + '<img src="' + esc(opts.info) + '" alt="" draggable="false">'
    + '<div class="npc-fx-info-text"><div class="npc-fx-info-name">' + esc(card.name) + '</div>'
    + (card.desc ? '<div class="npc-fx-info-sub">' + esc(card.desc) + '</div>' : "")
    + '<div class="npc-fx-info-rule"></div>'
    + (lore ? '<div class="npc-fx-info-lore">' + esc(lore) + '</div>' : '<div class="npc-fx-info-empty">' + esc(opts.labels.loreEmpty) + '</div>')
    + '</div></div>';
}

/* ───────────────────────────── показ ───────────────────────────── */

let _closeReveal = null;
const _next = []; // карточки, пришедшие, пока показывают предыдущую

/** Игрок получил карточку: прилёт рубашкой, переворот, имя ложится на табличку. */
export async function showReveal(card, opts) {
  if (_closeReveal) {
    if (!_next.some(n => n.card.id === card.id)) _next.push({ card, opts });
    return;
  }
  const ov = document.createElement("div");
  ov.className = "npc-rv";
  ov.innerHTML = '<div class="npc-rv-dim"></div><div class="npc-rv-rays"></div><div class="npc-rv-glow"></div>'
    + '<canvas class="npc-rv-fx"></canvas>'
    + '<div class="npc-rv-stage"><div class="npc-fx-scale" style="--rs:' + fxScale() + '">'
    + '<div class="npc-rv-fly"><div class="npc-rv-float"><div class="npc-fx-tilt"><div class="npc-fx-flip back">'
    + '<div class="npc-fx-front">' + opts.html + '</div>' + backFace(opts)
    + '</div></div></div></div></div></div>'
    + '<div class="npc-rv-flash"></div>'
    + '<div class="npc-rv-title"><span>' + esc(card.name) + '</span></div>'
    + '<div class="npc-rv-hint">' + esc(opts.labels.revealHint) + '</div>';
  document.body.appendChild(ov);
  ov.addEventListener("load", opts.fit, true);

  const fx = makeFx(ov.querySelector("canvas"));
  const cardEl = ov.querySelector(".npc-card");
  const fly = ov.querySelector(".npc-rv-fly"), flip = ov.querySelector(".npc-fx-flip"), tilt = ov.querySelector(".npc-fx-tilt");
  wheelZoom(ov, ov.querySelector(".npc-fx-scale"));
  // Пока имя не легло — на карточке его нет, описание проявится по буквам
  cardEl.classList.add("npc-rv-noname");
  const descEl = cardEl.querySelector(".npc-card-desc");
  if (descEl) descEl.innerHTML = [...descEl.textContent].map(c => '<span class="npc-rv-ch">' + esc(c) + "</span>").join("");

  const font = (el) => parseFloat(getComputedStyle(el).fontSize) || 1;
  const center = () => { const r = flip.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r]; };
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    ov.classList.add("out");
    removeEventListener("keydown", onKey, true);
    setTimeout(() => {
      fx.stop();
      ov.remove();
      _closeReveal = null;
      const next = _next.shift();
      if (next) showReveal(next.card, next.opts);
    }, 450);
  };
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  _closeReveal = close;
  addEventListener("keydown", onKey, true);
  // Показ приходит, когда игрок щёлкает по игре: первый миг щелчки не в счёт
  const t0 = performance.now();
  ov.addEventListener("click", (e) => {
    if (performance.now() - t0 < 800) return;
    if (ov.classList.contains("ready") || !e.target.closest(".npc-fx-flip")) close();
  });
  ov.addEventListener("pointermove", (e) => {
    if (!ov.classList.contains("ready")) return;
    const [nx, ny] = tiltFromEvent(e, flip, 0.8);
    setTilt(cardEl, tilt, nx, ny);
  });

  requestAnimationFrame(() => ov.classList.add("in"));
  fx.dust(40);

  // Картинки первый раз качаются с компьютера ГМа: без них прилетит пустая рамка
  const stage = ov.querySelector(".npc-rv-stage");
  stage.style.opacity = "0";
  await Promise.race([
    Promise.allSettled([...ov.querySelectorAll("img")].map(i => { i.loading = "eager"; return i.decode(); })),
    wait(2500),
  ]);
  if (closed) return;
  // Арт, загрузившийся до слушателя или раньше load, — сразу целиком, без скачка на виду
  ov.querySelectorAll(".npc-card-art img").forEach(i => { if (i.complete) opts.fit?.({ target: i }); });

  // 1. Прилёт рубашкой вперёд со шлейфом
  const anim = fly.animate([
    { transform: "translate3d(-18vw, 60vh, -1600px) rotateX(50deg) rotateZ(-30deg) rotateY(-720deg)" },
    { transform: "translate3d(0, 0, 0) rotateX(0deg) rotateZ(0deg) rotateY(0deg)" },
  ], { duration: 1000, easing: "cubic-bezier(.15,.85,.3,1)", fill: "both" });
  // Прозрачность — только у плоской сцены: на 3D-слоях она сплющивает карточку
  stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, fill: "both" });
  const trail = setInterval(() => { const [x, y] = center(); fx.glitter(x, y, 4, 70); }, 30);
  await anim.finished.catch(() => {});
  clearInterval(trail);
  if (closed) return;

  // 2. Касание: кольцо, карточка «заряжается»
  let [x, y, r] = center();
  fx.ring(x, y, r.width * 1.1, 6, "200,220,255");
  fx.glitter(x, y, 24, r.width * 0.8);
  ov.classList.add("charge");
  await wait(520);
  if (closed) return;

  // 3. Переворот: вспышка, искры, лучи
  flip.classList.add("turning");
  flip.classList.remove("back");
  await wait(260);
  [x, y, r] = center();
  ov.classList.add("burst");
  fx.ring(x, y, r.width * 1.9, 14);
  fx.ring(x, y, r.width * 1.3, 6, "255,250,235");
  fx.spark(x, y, 140, card.foil ? 1.25 : 1);
  fx.glitter(x, y, 60, r.width);
  await wait(700);
  if (closed) return;

  // 4. Имя поднимается снизу крупно
  const title = ov.querySelector(".npc-rv-title span");
  ov.classList.add("named");
  await wait(1500);
  if (closed) return;
  flip.classList.remove("turning");

  // 5. …и ложится на своё место на карточке
  const nameEl = cardEl.querySelector(".npc-card-name");
  if (nameEl) {
    const tr = title.getBoundingClientRect(), nr = nameEl.getBoundingClientRect();
    // по кеглю, а не по высоте: длинное имя на карточке занимает две строки
    const k = font(nameEl) * (Number(ov.querySelector(".npc-fx-scale").style.getPropertyValue("--rs")) || 1) / font(title);
    const dx = (nr.left + nr.width / 2) - (tr.left + tr.width / 2), dy = (nr.top + nr.height / 2) - (tr.top + tr.height / 2);
    const trailT = setInterval(() => { const q = title.getBoundingClientRect(); fx.glitter(q.left + q.width / 2, q.top + q.height + 4, 1, q.width * 0.4); }, 45);
    const land = title.animate([
      { transform: "translate(0, 0) scale(1)" },
      { transform: `translate(${dx}px, ${dy}px) scale(${k})` },
    ], { duration: 850, easing: "cubic-bezier(.55,0,.25,1)", fill: "forwards" });
    await land.finished.catch(() => {});
    clearInterval(trailT);
    if (closed) return;
    fx.glitter(nr.left + nr.width / 2, nr.top + nr.height / 2, 12, nr.width * 0.9);
  }
  cardEl.classList.add("npc-rv-name-in");
  title.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: "forwards" });
  await wait(250);

  // 6. Описание проявляется по буквам
  for (const ch of cardEl.querySelectorAll(".npc-rv-ch")) {
    if (closed) return;
    ch.classList.add("on");
    await wait(ch.textContent === " " ? 10 : 32);
  }
  await wait(300);
  if (closed) return;
  ov.classList.add("ready");
  // Ровная пыль, пока открыт показ
  const amb = setInterval(() => { if (closed) return clearInterval(amb); fx.dust(3); }, 400);
}

/* ───────────────────────────── осмотр ───────────────────────────── */

/** Левая кнопка в коллекции — рассмотреть, правая — сразу оборотом. */
let _closeInspect = null;
export function showInspect(card, showInfo, opts) {
  _closeInspect?.();
  // Коллекцию могли вынести в отдельное окно — осмотр открывается в нём же
  const doc = opts.doc ?? document, win = doc.defaultView;
  const ov = doc.createElement("div");
  ov.className = "npc-ins";
  ov.innerHTML = '<div class="npc-ins-dim"></div>'
    + '<div class="npc-ins-stage"><div class="npc-fx-scale" style="--rs:' + fxScale(win) + '">'
    + '<div class="npc-fx-tilt"><div class="npc-fx-flip npc-ins-pop' + (showInfo ? " info" : "") + '">'
    + '<div class="npc-fx-front">' + opts.html + '</div>' + infoFace(card, opts)
    + '</div></div></div></div>'
    + '<div class="npc-rv-hint">' + esc(opts.labels.inspectHint) + '</div>';
  doc.body.appendChild(ov);
  ov.addEventListener("load", opts.fit, true);
  win.requestAnimationFrame(() => ov.classList.add("in"));

  const flip = ov.querySelector(".npc-fx-flip"), tilt = ov.querySelector(".npc-fx-tilt"), cardEl = ov.querySelector(".npc-card");
  wheelZoom(ov, ov.querySelector(".npc-fx-scale"));
  const close = () => {
    if (ov.classList.contains("out")) return;
    ov.classList.add("out");
    win.removeEventListener("keydown", onKey, true);
    if (_closeInspect === close) _closeInspect = null;
    setTimeout(() => ov.remove(), 300);
  };
  _closeInspect = close;
  const onKey = (e) => {
    if (e.key !== "Escape" || _closeReveal) return; // поверх осмотра показ — Esc сначала его
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  // Захват: Esc закрывает осмотр, а не окно коллекции под ним
  win.addEventListener("keydown", onKey, true);
  // Двойной щелчок по карточке открыл бы осмотр и тут же закрыл его
  const t0 = performance.now(), early = () => performance.now() - t0 < 350;
  ov.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!early()) flip.classList.toggle("info"); });
  ov.addEventListener("click", (e) => { if (!early() && !e.target.closest(".npc-fx-flip")) close(); });
  ov.addEventListener("pointermove", (e) => {
    const [nx, ny] = tiltFromEvent(e, flip, 0.6);
    setTilt(cardEl, tilt, nx, ny);
  });
}

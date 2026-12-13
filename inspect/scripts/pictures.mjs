/** 🔥 Осмотр — картинки в текстах: письмо, знак, рисунок. Общее для плашки и дневника. */

const L = (k) => game.i18n.localize(`BURNINSPECT.${k}`);

/**
 * Рисунок чернилами на прозрачном или лист бумаги. Первому крупно нужен фон,
 * второй лежит сам и отбрасывает тень.
 */
export function isInk(img) {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 24;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data;
    let solid = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 200) solid++;
    return solid < 24 * 24 * 0.5;
  } catch {
    return false; // картинка с чужого сайта: точки браузер не отдаёт
  }
}

/** Картинки внутри root открываются крупно по щелчку. */
export function dressPictures(root) {
  for (const img of root.querySelectorAll("img")) {
    if (img.closest("a")) continue;
    img.classList.add("burn-pic");
    img.tabIndex = 0;
    img.setAttribute("role", "button");
    img.setAttribute("aria-label", img.alt || L("OpenPicture"));
    img.addEventListener("click", () => openPicture(img));
    img.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicture(img); }
    });
    const look = () => img.classList.toggle("ink", isInk(img));
    if (img.complete && img.naturalWidth) look();
    else img.addEventListener("load", look, { once: true });
  }
}

let closeOpen = null;

/** Картинка во весь экран. Закрывается щелчком или Esc. */
export function openPicture({ src, alt }) {
  closeOpen?.();
  const box = document.createElement("div");
  box.className = "burn-inspect-zoom";
  const big = document.createElement("img");
  big.addEventListener("load", () => box.classList.toggle("ink", isInk(big)));
  big.src = src;
  big.alt = alt;
  box.append(big);
  document.body.append(box);
  const close = () => {
    if (closeOpen !== close) return;
    closeOpen = null;
    window.removeEventListener("keydown", onKey, true);
    box.classList.remove("open");
    setTimeout(() => box.remove(), 220);
  };
  const onKey = (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  };
  closeOpen = close;
  box.addEventListener("click", close);
  window.addEventListener("keydown", onKey, true);
  void box.offsetWidth; // раскладка сейчас, чтобы появление было плавным
  box.classList.add("open");
}

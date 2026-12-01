/**
 * 🔥 Добыча — расклад на бой, чистая логика без Foundry.
 * Бюджет боя делится по мобам: опасность задаёт долю, тип существа — что
 * именно лежит (монеты и вещи или части для разделки).
 */

/** Сколько «стоит» моб по опасности, зм. Опорные точки, между ними — плавно. */
const CURVE = [[0, 5], [1, 25], [4, 80], [5, 110], [10, 400], [11, 600], [16, 2500], [17, 3500], [24, 15000], [30, 40000]];

export function valueByCr(cr) {
  const c = Math.min(30, Math.max(0, Number(cr) || 0));
  for (let i = 1; i < CURVE.length; i++) {
    const [a, x] = CURVE[i - 1], [b, y] = CURVE[i];
    if (c <= b) return Math.round(Math.exp(Math.log(x) + (Math.log(y) - Math.log(x)) * ((c - a) / (b - a))));
  }
  return CURVE.at(-1)[1];
}

/**
 * Тип существа → что с него взять.
 * coin — доля монет, rate — насколько он «богат» для своей опасности,
 * harvest — части для разделки, skill — её навык.
 */
export const TYPES = Object.freeze({
  humanoid: { coin: 0.5, rate: 1 },
  giant: { coin: 0.6, rate: 1 },
  fey: { coin: 0.3, rate: 0.8 },
  fiend: { coin: 0.4, rate: 0.9 },
  celestial: { coin: 0.2, rate: 0.8 },
  undead: { coin: 0.4, rate: 0.7 },
  aberration: { rate: 0.6, skill: "arc", harvest: ["gland", "eye"] },
  beast: { rate: 0.4, skill: "sur", harvest: ["hide", "fang"] },
  monstrosity: { rate: 0.6, skill: "nat", harvest: ["hide", "gland", "fang"] },
  dragon: { rate: 1, skill: "nat", harvest: ["scale", "blood", "fang"] },
  plant: { rate: 0.4, skill: "nat", harvest: ["sap", "seed"] },
  ooze: { rate: 0.4, skill: "nat", harvest: ["slime"] },
  construct: { rate: 0.6, skill: "arc", harvest: ["core", "parts"] },
  elemental: { rate: 0.6, skill: "arc", harvest: ["essence"] }
});

export const HARVEST_IMG = Object.freeze({
  hide: "icons/commodities/leather/fur-brown-gold.webp",
  fang: "icons/commodities/bones/tooth-canine-tan.webp",
  gland: "icons/commodities/biological/organ-stomach.webp",
  eye: "icons/commodities/biological/eye-blue-gold.webp",
  scale: "icons/commodities/leather/scales-green.webp",
  blood: "icons/consumables/potions/vial-cork-red.webp",
  sap: "icons/commodities/materials/liquid-green.webp",
  seed: "icons/commodities/materials/plant-seed-pod.webp",
  slime: "icons/commodities/materials/slime-green.webp",
  core: "icons/commodities/tech/cog-bronze.webp",
  parts: "icons/commodities/tech/cog-large-steel-white.webp",
  essence: "icons/commodities/materials/glass-orb-blue.webp"
});

/** Что чаще лежит в карманах: вес вида вещи; вида нет в списке — не кладём. */
const LIKES = Object.freeze({
  humanoid: { consumable: 4, weapon: 2, equipment: 2, loot: 3, tool: 0.7 },
  giant: { loot: 4, weapon: 1, consumable: 1, equipment: 1 },
  undead: { loot: 4, equipment: 1, weapon: 1 },
  fey: { loot: 3, consumable: 3, equipment: 1 },
  fiend: { loot: 3, consumable: 2, weapon: 1, equipment: 1 },
  celestial: { loot: 3, consumable: 2, equipment: 1 }
});

export const typeOf = (t) => TYPES[t] ?? TYPES.humanoid;

const RANK = ["", "common", "uncommon", "rare", "veryRare", "legendary", "artifact"];
/** До какой редкости доходит добыча с моба этой опасности. */
export const maxRarity = (cr) => (cr >= 17 ? 5 : cr >= 11 ? 4 : cr >= 5 ? 3 : 2);
export const rarityRank = (r) => Math.max(0, RANK.indexOf(r ?? ""));

/** Сложность боя по таблице опыта dnd5e: thresholds — [лёгкий, средний, тяжёлый]. */
export function difficultyOf(xp, thresholds) {
  const [low, mid, high] = thresholds ?? [];
  if (!high || !xp) return "unknown";
  if (xp < low) return "trivial";
  if (xp < mid) return "low";
  if (xp < high) return "moderate";
  return xp < high * 1.5 ? "high" : "deadly";
}
export const FACTOR = Object.freeze({ unknown: 1, trivial: 0.5, low: 0.75, moderate: 1, high: 1.5, deadly: 2 });

/** Сколько бюджета положено бою: сумма по мобам с поправкой на сложность. */
export function suggestBudget(mobs, difficulty = "unknown") {
  const sum = mobs.reduce((s, m) => s + valueByCr(m.cr) * typeOf(m.type).rate, 0);
  return Math.round(sum * (FACTOR[difficulty] ?? 1));
}

/** Доли бюджета: целые, в сумме ровно budget (весь остаток — самому опасному). */
export function shares(mobs, budget) {
  const w = mobs.map((m) => valueByCr(m.cr) * typeOf(m.type).rate);
  const total = w.reduce((a, b) => a + b, 0);
  if (!total || budget <= 0) return mobs.map(() => 0);
  const out = w.map((x) => Math.floor((budget * x) / total));
  out[w.indexOf(Math.max(...w))] += Math.floor(budget) - out.reduce((a, b) => a + b, 0);
  return out;
}

/** Цена вещи: своя, а без неё — по редкости (DMG 2024, расходуемое вдвое дешевле). */
const RARITY_PRICE = { common: 100, uncommon: 400, rare: 4000, veryRare: 40000, legendary: 200000 };
export function worth(price, rarity, type) {
  if (price > 0) return price;
  const p = RARITY_PRICE[rarity] ?? 0;
  return type === "consumable" ? p / 2 : p;
}

const pick = (list, rnd) => list[Math.min(list.length - 1, Math.floor(rnd() * list.length))];
export const dcFor = (cr) => Math.min(20, 10 + Math.floor((Number(cr) || 0) / 2));

/** Вещи из набора под деньги: до max штук, не дороже остатка и не дешевле его десятой части. */
export function pickItems(pool, money, cr, rnd, max = 3, likes = null) {
  const out = [];
  let left = money;
  const cap = maxRarity(cr);
  while (out.length < max && left >= 1) {
    const fit = pool.filter((p) => p.price > 0 && p.price <= left && p.price >= left * 0.1
      && rarityRank(p.rarity) <= cap && !out.includes(p));
    if (!fit.length) break;
    // Сначала вид вещи по весу, потом сама вещь: иначе побеждает самый длинный список.
    const kinds = likes ? [...new Set(fit.map((p) => p.type))].filter((k) => likes[k]) : [];
    if (likes && !kinds.length) break;
    let from = fit;
    if (kinds.length) {
      let x = rnd() * kinds.reduce((s, k) => s + likes[k], 0);
      const kind = kinds.find((k) => (x -= likes[k]) < 0) ?? kinds.at(-1);
      from = fit.filter((p) => p.type === kind);
    }
    const p = pick(from, rnd);
    out.push(p);
    left -= p.price;
    // Не всегда набивать карманы доверху.
    if (rnd() < 0.35) break;
  }
  return { items: out, left };
}

/**
 * План расклада.
 * @param {{id, cr, type, fixed?: object[]}[]} mobs — fixed: вещи из своей таблицы ГМа
 * @param {{budget, pool, rnd?, coins?, items?}} opt
 * @returns {Record<string, {share, coins: {now, max}, items: object[], harvest: object[]|null, skill, dc}>}
 */
export function planScatter(mobs, { budget, pool = [], rnd = Math.random, coins = true, items = true }) {
  const part = shares(mobs, budget);
  const out = {};
  mobs.forEach((m, i) => {
    const t = typeOf(m.type), share = part[i], dc = dcFor(m.cr);
    const res = { share, coins: { now: 0, max: 0 }, items: [], harvest: null, skill: t.skill ?? "prc", dc };
    out[m.id] = res;
    if (m.fixed) {
      // Своя таблица: её вещи как есть, монетами — что осталось от доли.
      res.items = m.fixed.map((p) => ({ ...p, check: rarityRank(p.rarity) >= 2, dc }));
      res.skill = "prc";
      const spent = m.fixed.reduce((s, p) => s + (p.price || 0), 0);
      if (coins) res.coins.max = Math.max(0, Math.round(share - spent));
    } else if (t.harvest) {
      if (!items) return;
      const n = Math.max(1, Math.min(t.harvest.length, 1 + Math.floor(rnd() * t.harvest.length)));
      const each = Math.max(1, Math.round(share / n));
      const bag = [...t.harvest];
      res.harvest = Array.from({ length: n }, () => {
        const kind = pick(bag, rnd);
        bag.splice(bag.indexOf(kind), 1);
        return { kind, price: each, dc: Math.max(5, dc + Math.round((rnd() - 0.5) * 4)) };
      });
      return;
    } else {
      const money = items ? Math.round(share * (coins ? 1 - t.coin : 1)) : 0;
      const got = pickItems(pool, money, m.cr, rnd, 3, LIKES[m.type] ?? LIKES.humanoid);
      res.items = got.items.map((p) => ({ ...p, dc, check: rarityRank(p.rarity) >= 2 || rnd() < 0.4 }));
      const spent = got.items.reduce((s, p) => s + p.price, 0);
      if (coins) res.coins.max = Math.max(0, Math.round(share - spent));
    }
    res.coins.now = Math.round(res.coins.max * 0.4);
  });
  return out;
}

/* ─────────────────────────────── Спор за вещь ─────────────────────────── */

export const CONTEST = Object.freeze({ NONE: "none", VALUE: "value", ALL: "all" });

/** Спорят ли за вещь: при режиме «ценное» — от необычной и всё неопознанное. */
export function isContested(it, rarity, mode, heroes) {
  if (mode === CONTEST.NONE || heroes < 2 || it.clue) return false;
  return mode === CONTEST.ALL || it.unident || rarityRank(rarity) >= 2;
}

/**
 * Победитель по броскам: rounds — список кругов {userId: число}.
 * null — ничья в последнем круге, нужен ещё круг среди tied.
 */
export function winnerOf(round) {
  const list = Object.entries(round);
  const top = Math.max(...list.map(([, v]) => v));
  const tied = list.filter(([, v]) => v === top).map(([k]) => k);
  return { winner: tied.length === 1 ? tied[0] : null, tied };
}

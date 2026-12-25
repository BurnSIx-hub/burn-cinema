/** Реакции зала: что умеет зал. Без Foundry — для самопроверки. */

/** Табло пульта по порядку. n — сколько записей у реакции: каждый раз играет другая. */
export const REACTIONS = [
  { id: "applause", icon: "hands-clapping", n: 4 },
  { id: "laugh", icon: "face-laugh", n: 4 },
  { id: "roar", icon: "face-laugh-squint", n: 3 },
  { id: "cheer", icon: "bullhorn", n: 3 },
  { id: "ooh", icon: "face-surprise", n: 5 },
  { id: "aww", icon: "heart", n: 1 },
  { id: "gasp", icon: "face-flushed", n: 3 },
  { id: "groan", icon: "face-frown", n: 2 },
  { id: "boo", icon: "thumbs-down", n: 3 },
  { id: "whistle", icon: "wind", n: 2 },
  { id: "slowclap", icon: "hand", n: 1 },
  { id: "crickets", icon: "moon", n: 1 },
  { id: "drumroll", icon: "drum", n: 2 },
  { id: "rimshot", icon: "drum-steelpan", n: 2 },
  { id: "trombone", icon: "face-sad-tear", n: 2 },
];

const byId = new Map(REACTIONS.map((r) => [r.id, r]));

/** Запись реакции: не та, что играла в прошлый раз. */
export function pickTake(id, last, random = Math.random) {
  const n = byId.get(id)?.n ?? 0;
  if (n < 2) return n;
  const k = 1 + Math.floor(random() * (last ? n - 1 : n));
  return last && k >= last ? k + 1 : k;
}

/** Просьба Мастера из сокета: только свои записи, громкость от 0 до 1, at — когда нажато по часам сервера. null — не наша. */
export function readCue(msg) {
  const r = typeof msg?.id === "string" ? byId.get(msg.id) : null;
  if (!r || !Number.isInteger(msg.take) || msg.take < 1 || msg.take > r.n || !Number.isFinite(msg.volume) || !Number.isFinite(msg.at)) return null;
  return { id: r.id, take: msg.take, volume: Math.min(1, Math.max(0, msg.volume)), at: msg.at };
}

export const fileOf = (id, take) => `modules/burn-cinema/audience/sounds/${id}-${take}.ogg`;
export const allFiles = () => REACTIONS.flatMap((r) => Array.from({ length: r.n }, (_, i) => fileOf(r.id, i + 1)));

/**
 * 🔥 Cinema — проверка броска навыка, о котором сообщил игрок.
 *
 * Игрок кидает у себя (окно броска, преимущество — как обычно) и шлёт ГМу
 * итог. Итог из пакета не берём на веру: такой бросок должен лежать в чате —
 * сообщение этого игрока, за этого актёра, нужного навыка, свежее и ещё не
 * засчитанное. Подделать можно и сообщение, но уже не одной строкой в консоли.
 *
 * Сообщение создаётся раньше, чем игрок шлёт пакет, но до клиента ГМа может
 * дойти чуть позже — поэтому недолго ждём.
 */

const used = new Set(); // id сообщений, уже засчитанных как бросок
const MAX_AGE = 5 * 60 * 1000;

const came = new Map(); // id сообщения → когда оно пришло сюда
Hooks.on("createChatMessage", (m) => came.set(m.id, performance.now()));
/** Возраст сообщения, мс. По дате — только у тех, что были в чате до загрузки страницы: часы сервера и ГМа могут расходиться. */
const ageOf = (m) => (came.has(m.id) ? performance.now() - came.get(m.id) : Date.now() - (m.timestamp ?? 0));

/** Навык броска: dnd5e 6.x — сообщение типа "check" с system.skill, раньше — flags.dnd5e.roll. */
function skillOf(m) {
  if (m.type === "check" && m.system?.skill) return m.system.skill;
  const r = m.flags?.dnd5e?.roll;
  return r?.type === "skill" ? r.skillId : null;
}

function matches(m, { userId, actorId, skill, total }) {
  if (used.has(m.id) || (m.author?.id ?? m.user?.id) !== userId) return false;
  if (skillOf(m) !== skill) return false;
  if (actorId && m.speaker?.actor !== actorId) return false;
  if (ageOf(m) > MAX_AGE) return false;
  return (m.rolls ?? []).some((roll) => roll.total === total);
}

/** true — бросок найден и засчитан (второй раз то же сообщение не пройдёт). */
export async function claimSkillRoll({ userId, actorId, skill, total, wait = 3000 }) {
  if (!Number.isFinite(total)) return false;
  const until = Date.now() + wait;
  for (;;) {
    const list = game.messages.contents;
    for (let i = list.length - 1; i >= 0 && i >= list.length - 50; i--) {
      if (matches(list[i], { userId, actorId, skill, total })) {
        used.add(list[i].id);
        return true;
      }
    }
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 150));
  }
}

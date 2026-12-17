/**
 * Socket layer. Foundry core socket (no socketlib dependency).
 *
 * Message flow:
 *   GM  → all : { t:"openVote",  sid }   players auto-open the vote dialog
 *   GM  → all : { t:"closeVote", sid }   everyone closes the open dialog
 *   player→GM : { t:"vote", sid, scores }  GM stores it, other players never get it
 * sid — id сессии главы.
 *
 * Окно «Оценки глав» обновляется само: запись настройки приходит всем (main.mjs).
 */

import { recordVote, fmtScore, mean, i18n } from "./store.mjs";
import { cleanScores } from "./logic.mjs";

const CHANNEL = "module.burn-cinema"; // единый канал контейнера

let dialogs = null; // {open, close} — injected by main.mjs to avoid a circular import

export function wireSocket(voteDialogs) {
  dialogs = voteDialogs;
  game.socket.on(CHANNEL, onMessage);
}

/**
 * senderId подставляет сервер — подделать его нельзя. Команды окнам шлёт только
 * ГМ; голос пишется за отправителя и только в открытую сессию.
 */
async function onMessage(msg, senderId) {
  if (!game.ready || !msg || typeof msg !== "object") return; // пришедшее во время загрузки ядро повторит
  const sender = game.users.get(senderId);
  if (!sender) return;
  if (msg.t === "vote") {
    // Only the GM writes. If several GMs are online, the primary one wins.
    if (game.users.activeGM?.isSelf) await storeVote(msg.sid, senderId, msg.scores);
  } else if (!sender.isGM) return;
  // Players (and any non-GM) get the rating dialog popped for them.
  else if (msg.t === "openVote") { if (!game.user.isGM) dialogs.open(msg.sid); }
  else if (msg.t === "closeVote") dialogs.close(msg.sid);
}

async function storeVote(sid, userId, scores) {
  const hit = await recordVote(sid, userId, scores, { openOnly: true });
  if (!hit) return false;
  ui.notifications?.info(
    i18n("Notify.GotVote", {
      user: game.users.get(userId)?.name ?? userId,
      // Записанное, а не присланное: голос обрезан по критериям и шкале главы.
      score: fmtScore(mean(Object.values(cleanScores(scores, hit.chapter.criteria, hit.chapter.scale))))
    })
  );
  return true;
}

/** Send to everyone else. */
function broadcast(msg) {
  game.socket.emit(CHANNEL, msg);
}

/** ГМ: открыть окно оценки игрокам. */
export const callVote = (sid) => broadcast({ t: "openVote", sid });

/** ГМ: закрыть окна оценки у всех и у себя (своё сообщение сокет не возвращает). */
export function endVote(sid) {
  broadcast({ t: "closeVote", sid });
  dialogs.close(sid);
}

/** Submit a vote. Голос ГМа, который сам их и пишет, идёт мимо сокета. → записан или отправлен */
export async function sendVote(sid, scores) {
  if (game.users.activeGM?.isSelf) return storeVote(sid, game.user.id, scores);
  const gm = game.users.activeGM;
  if (!gm) return false;
  game.socket.emit(CHANNEL, { t: "vote", sid, scores }, { recipients: [gm.id] });
  return true;
}

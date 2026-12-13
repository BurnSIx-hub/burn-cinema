/**
 * Socket layer. Foundry core socket (no socketlib dependency).
 *
 * Message flow:
 *   GM  → all : { t:"openVote",  chapterId }   players auto-open the vote dialog
 *   GM  → all : { t:"closeVote", chapterId }   everyone closes the open dialog
 *   player→GM : { t:"vote", chapterId, scores }  GM stores it, other players never get it
 *
 * Окно «Оценки глав» обновляется само: запись настройки приходит всем (main.mjs).
 */

import { recordVote, fmtScore, mean, i18n } from "./store.mjs";

const CHANNEL = "module.burn-cinema"; // единый канал контейнера

let dialogs = null; // {open, close} — injected by main.mjs to avoid a circular import

export function wireSocket(voteDialogs) {
  dialogs = voteDialogs;
  game.socket.on(CHANNEL, onMessage);
}

/**
 * senderId подставляет сервер — подделать его нельзя. Команды окнам шлёт только
 * ГМ; голос пишется за отправителя и только в открытую главу.
 */
async function onMessage(msg, senderId) {
  if (!game.ready || !msg || typeof msg !== "object") return; // пришедшее во время загрузки ядро повторит
  const sender = game.users.get(senderId);
  if (!sender) return;
  if (msg.t === "vote") {
    // Only the GM writes. If several GMs are online, the primary one wins.
    if (game.users.activeGM?.isSelf) await storeVote(msg.chapterId, senderId, msg.scores);
  } else if (!sender.isGM) return;
  // Players (and any non-GM) get the rating dialog popped for them.
  else if (msg.t === "openVote") { if (!game.user.isGM) dialogs.open(msg.chapterId); }
  else if (msg.t === "closeVote") dialogs.close(msg.chapterId);
}

async function storeVote(chapterId, userId, scores) {
  const ch = await recordVote(chapterId, userId, scores, { openOnly: true });
  if (!ch) return false;
  ui.notifications?.info(
    i18n("Notify.GotVote", {
      user: game.users.get(userId)?.name ?? userId,
      score: fmtScore(mean(Object.values(scores ?? {}).map(Number)))
    })
  );
  return true;
}

/** Send to everyone else. */
function broadcast(msg) {
  game.socket.emit(CHANNEL, msg);
}

/** ГМ: открыть окно оценки игрокам. */
export const callVote = (chapterId) => broadcast({ t: "openVote", chapterId });

/** ГМ: закрыть окна оценки у всех и у себя (своё сообщение сокет не возвращает). */
export function endVote(chapterId) {
  broadcast({ t: "closeVote", chapterId });
  dialogs.close(chapterId);
}

/** Submit a vote. Голос ГМа, который сам их и пишет, идёт мимо сокета. → записан или отправлен */
export async function sendVote(chapterId, scores) {
  if (game.users.activeGM?.isSelf) return storeVote(chapterId, game.user.id, scores);
  const gm = game.users.activeGM;
  if (!gm) return false;
  game.socket.emit(CHANNEL, { t: "vote", chapterId, scores }, { recipients: [gm.id] });
  return true;
}

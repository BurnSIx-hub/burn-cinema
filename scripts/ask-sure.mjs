/**
 * 🔥 Cinema — вопрос перед необратимым: на кнопках действие и «Отмена», а не «Да» и «Нет».
 * `content` — готовый HTML, имена в нём экранирует тот, кто спрашивает.
 * Enter, Esc и крестик ничего не делают: ответ true даёт только сама кнопка действия.
 */
export async function askSure({ title, content, action = title, icon = "fa-solid fa-trash" }) {
  const answer = await foundry.applications.api.DialogV2.wait({
    window: { title }, position: { width: 460 }, rejectClose: false,
    content: `<p style="overflow-wrap: anywhere">${content}</p>`,
    buttons: [
      { action: "yes", label: action, icon },
      { action: "no", label: game.i18n.localize("ELS.Cancel"), type: "button", default: true },
    ],
  });
  return answer === "yes";
}

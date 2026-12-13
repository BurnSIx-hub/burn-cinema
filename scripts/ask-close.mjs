/**
 * 🔥 Cinema — вопрос о несохранённой правке: «Сохранить», «Не сохранять», «Отмена».
 */

const asking = new WeakMap(); // окно → вопрос, который уже на экране

async function ask(app, { title, text, hint, labels, save }) {
  const esc = foundry.utils.escapeHTML;
  const answer = await foundry.applications.api.DialogV2.wait({
    window: { title }, modal: true, position: { width: 460 },
    // имя без пробелов переносится, а не вылезает за край
    content: `<div style="overflow-wrap: anywhere"><p><strong>${esc(text)}</strong></p><p>${esc(hint)}</p></div>`,
    renderOptions: { window: { windowId: app.window.windowId } }, // рядом с окном, даже если оно вынесено
    buttons: [
      { action: "save", label: labels.save, icon: "fa-solid fa-floppy-disk", default: true },
      { action: "drop", label: labels.drop, type: "button" },
      { action: "cancel", label: labels.cancel, type: "button" },
    ],
  });
  return answer === "drop" || (answer === "save" && !!(await save()));
}

/**
 * Можно ли расстаться с правкой. `save` сохраняет её и отвечает, удалось ли;
 * не удалось — окно остаётся. Второй крестик или Esc ждёт ответа на тот же вопрос.
 */
export async function mayLeave(app, question, options = {}) {
  const win = app.element?.ownerDocument.defaultView;
  if (!win || win.closed) return true; // вынесенное окно закрыла система: оставлять уже нечего
  if (!asking.has(app)) asking.set(app, ask(app, question).finally(() => asking.delete(app)));
  if (await asking.get(app)) return true;
  // По Esc ядро ждёт закрытия окон и, если ни одно не закрылось, открывает главное меню.
  // Окно оставили нарочно — меню ни к чему, поэтому ожидание не завершаем.
  if (options.closeKey) await new Promise(() => {});
  return false;
}

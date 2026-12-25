/**
 * 判断键盘事件触发目标是否处于可编辑输入态（input/textarea/select/contentEditable）。
 * 处于输入态时必须禁止触发单键快捷键（例如 ?）。
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tagName = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    const contentEditable = el.getAttribute("contenteditable");
    if (contentEditable === "" || contentEditable === "true" || contentEditable === "plaintext-only") {
      return true;
    }
  }
  if (typeof el.closest === "function") {
    if (el.closest("[contenteditable='true'], [contenteditable=''], [role='textbox']")) {
      return true;
    }
  }
  return false;
}

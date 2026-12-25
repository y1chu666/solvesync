"use strict";

function bindDismiss(dialog) {
  const values = () =>
    JSON.stringify(
      Array.from(
        dialog.querySelectorAll("form input, form textarea, form select"),
        (field) => [field.name, field.value],
      ),
    );
  let original;
  let start;
  const capture = () => {
    original = values();
  };
  const dismiss = () => {
    if (!dialog.open) return;
    if (values() !== original && !window.confirm(i18n.t("common.discardChanges"))) return;
    dialog.close();
  };
  const outside = (event) => {
    if (event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX >= rect.right ||
      event.clientY < rect.top ||
      event.clientY >= rect.bottom
    );
  };
  dialog.addEventListener("pointerdown", (event) => {
    start = event.button === 0 && outside(event) ? event.pointerId : null;
  });
  dialog.addEventListener("pointercancel", () => {
    start = null;
  });
  dialog.addEventListener("click", (event) => {
    const backdrop =
      start != null &&
      (event.pointerId == null || start === event.pointerId) &&
      outside(event);
    start = null;
    if (backdrop) dismiss();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    dismiss();
  });
  capture();
  return { capture, dismiss };
}

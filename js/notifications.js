const root = document.querySelector("#toast-root");
const timers = new WeakMap();

function dismissToast(toast) {
  if (!toast || toast.dataset.dismissed === "true") return;
  toast.dataset.dismissed = "true";
  window.clearTimeout(timers.get(toast));
  toast.classList.remove("toast-visible");
  toast.classList.add("toast-dismissing");
  window.setTimeout(() => toast.remove(), 220);
}

export function notify(message, type = "info", duration = 3600) {
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  const content = document.createElement("span");
  content.className = "toast-message";
  content.textContent = message;
  const close = document.createElement("button");
  close.className = "toast-dismiss";
  close.type = "button";
  close.setAttribute("aria-label", "Dismiss notification");
  close.textContent = "×";
  close.addEventListener("click", () => dismissToast(toast));
  let pointerStart = null;
  toast.addEventListener("pointerdown", event => {
    if (event.target.closest("button")) return;
    pointerStart = { x: event.clientX, y: event.clientY };
    if (event.pointerType === "touch") toast.setPointerCapture(event.pointerId);
  });
  toast.addEventListener("pointerup", event => {
    if (!pointerStart) return;
    const dx = event.clientX - pointerStart.x;
    const dy = event.clientY - pointerStart.y;
    pointerStart = null;
    if (Math.abs(dx) >= 55 || dy <= -55) dismissToast(toast);
  });
  toast.addEventListener("pointercancel", () => { pointerStart = null; });
  let touchStart = null;
  toast.addEventListener("touchstart", event => {
    const touch = event.changedTouches[0];
    if (touch && !event.target.closest("button")) touchStart = { x: touch.clientX, y: touch.clientY };
  }, { passive: true });
  toast.addEventListener("touchend", event => {
    const touch = event.changedTouches[0];
    if (!touchStart || !touch) return;
    const dx = touch.clientX - touchStart.x;
    const dy = touch.clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(dx) >= 55 || dy <= -55) {
      event.preventDefault();
      dismissToast(toast);
    }
  }, { passive: false });
  toast.addEventListener("touchcancel", () => { touchStart = null; }, { passive: true });
  toast.append(content, close);
  root.append(toast);
  requestAnimationFrame(() => toast.classList.add("toast-visible"));
  const timer = window.setTimeout(() => dismissToast(toast), duration);
  timers.set(toast, timer);
}

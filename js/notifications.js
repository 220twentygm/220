const root = document.querySelector("#toast-root");
const timers = new WeakMap();

export function notify(message, type = "info", duration = 3600) {
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.textContent = message;
  root.append(toast);
  requestAnimationFrame(() => toast.classList.add("toast-visible"));
  const timer = window.setTimeout(() => {
    toast.classList.remove("toast-visible");
    window.setTimeout(() => toast.remove(), 220);
  }, duration);
  timers.set(toast, timer);
}

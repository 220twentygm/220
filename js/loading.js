export function beginLoading(element, label) {
  if (!element || element.dataset.loading === "true") return null;

  const wasDisabled = Boolean(element.disabled);
  const previousAriaBusy = element.getAttribute("aria-busy");
  const isButton = element.tagName === "BUTTON";
  const originalContent = isButton ? element.innerHTML : "";
  let indicator = null;

  element.dataset.loading = "true";
  element.disabled = true;
  element.setAttribute("aria-busy", "true");

  if (isButton) {
    const spinner = document.createElement("span");
    spinner.className = "button-spinner";
    spinner.setAttribute("aria-hidden", "true");
    element.replaceChildren(spinner, document.createTextNode(label));
  } else {
    indicator = document.createElement("span");
    indicator.className = "inline-loading-indicator";
    indicator.setAttribute("role", "status");
    indicator.setAttribute("aria-label", label);
    const spinner = document.createElement("span");
    spinner.className = "button-spinner";
    spinner.setAttribute("aria-hidden", "true");
    indicator.append(spinner);
    element.insertAdjacentElement("afterend", indicator);
  }

  return () => {
    if (!element.isConnected) return;
    delete element.dataset.loading;
    element.disabled = wasDisabled;
    if (previousAriaBusy === null) element.removeAttribute("aria-busy");
    else element.setAttribute("aria-busy", previousAriaBusy);
    if (isButton) element.innerHTML = originalContent;
    indicator?.remove();
  };
}

export async function withLoading(element, label, operation) {
  const restore = beginLoading(element, label);
  if (!restore) return;
  try {
    return await operation();
  } finally {
    restore();
  }
}

export const GAMBIA_NETWORKS = Object.freeze([
  Object.freeze({ code: "87", name: "Africell" }),
  Object.freeze({ code: "86", name: "Comium" }),
  Object.freeze({ code: "83", name: "QCell" }),
  Object.freeze({ code: "89", name: "Gamcel" })
]);

const networkCodes = new Set(GAMBIA_NETWORKS.map(network => network.code));

export function parseGambianPhone(value) {
  const digits = String(value || "").replace(/\D/g, "").replace(/^220/, "");
  const code = digits.slice(0, 2);
  return {
    carrier: networkCodes.has(code) ? code : "",
    subscriber: networkCodes.has(code) && /^\d{5}$/.test(digits.slice(2)) ? digits.slice(2) : ""
  };
}

export function isValidGambianPhone(value) {
  return typeof value === "string" && /^\+220(?:87|86|83|89)\d{5}$/.test(value);
}

export function formatGambianPhone(carrier, subscriber, { optional = false } = {}) {
  const code = String(carrier || "");
  const digits = String(subscriber || "").trim();
  if (optional && !code && !digits) return "";
  if (!networkCodes.has(code) || !/^\d{5}$/.test(digits)) {
    throw new Error("Choose a Gambian mobile network and enter its five-digit phone number.");
  }
  return `+220${code}${digits}`;
}

export function gambianPhoneInput({ name, label, value = "", required = false, full = false }) {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw new Error("Phone field name is invalid.");
  const parsed = parseGambianPhone(value);
  return `<fieldset class="form-field gambian-phone-field ${full ? "full" : ""}" data-gambian-phone>
    <legend>${label}</legend>
    <div class="gambian-phone-input"><span class="gambian-phone-country" aria-label="Country code +220">+220</span>
      <select class="select" name="${name}Carrier" aria-label="${label} network" ${required ? "required" : ""}><option value="" ${parsed.carrier ? "" : "selected"} disabled>Choose network</option>${GAMBIA_NETWORKS.map(network => `<option value="${network.code}" ${parsed.carrier === network.code ? "selected" : ""}>${network.code} · ${network.name}</option>`).join("")}</select>
      <input class="field" name="${name}Subscriber" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="5" pattern="[0-9]{5}" aria-label="${label} five-digit number" placeholder="00000" value="${parsed.subscriber}" ${required ? "required" : ""}>
    </div>
  </fieldset>`;
}

export function gambianPhoneFromForm(data, name, { optional = false } = {}) {
  return formatGambianPhone(data.get(`${name}Carrier`), data.get(`${name}Subscriber`), { optional });
}

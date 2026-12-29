import { MessagePayload, ModalBuilder } from "discord.js";

/**
 * Fam-Name und Fam-Farbe per .env (übernommen von Zenin): FAMILY_NAME=… ersetzt „Kovac“ überall, wo der Bot schreibt –
 * Discord-Nachrichten, Karten, Knöpfe, Fenster, Befehlsbeschreibungen und die Website. BRAND_COLOR=#rrggbb ersetzt
 * das Kovac-Lila (#8a46f0) in Karten und als Akzentfarbe der Website. Ohne Angaben bleibt alles wie im Code.
 */
const BASE_NAME = "Kovac", BASE_HEX = "#8a46f0", BASE_NUMBER = 0x8a46f0;
const clean = value => String(value ?? "").replace(/[<>"'`\\{}$]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
export const FAMILY = clean(process.env.FAMILY_NAME) || BASE_NAME;
export const FAMILY_UPPER = FAMILY.toLocaleUpperCase("de-DE");
const hex = /^#?[0-9a-f]{6}$/i.test(String(process.env.BRAND_COLOR ?? "").trim()) ? `#${String(process.env.BRAND_COLOR).trim().replace("#", "").toLowerCase()}` : null;
export const BRAND_HEX = hex ?? BASE_HEX;
/** true, wenn BRAND_COLOR gesetzt ist und vom Kovac-Lila abweicht – dann folgt auch die Website der Fam-Farbe. */
export const BRAND_CUSTOM = Boolean(hex) && hex !== BASE_HEX;
export const BRAND_NUMBER = Number.parseInt(BRAND_HEX.slice(1), 16);
const renamed = FAMILY !== BASE_NAME;
const active = renamed || BRAND_CUSTOM;
const upperBase = BASE_NAME.toLocaleUpperCase("de-DE");
const KEEP = new Set(["custom_id", "url", "id", "icon_url", "proxy_url", "emoji"]);

export function brandText(text) {
  if (!active || typeof text !== "string") return text;
  const named = renamed ? text.replaceAll(upperBase, FAMILY_UPPER).replaceAll(BASE_NAME, FAMILY) : text;
  return BRAND_CUSTOM ? named.replace(/#8a46f0/gi, BRAND_HEX) : named;
}

/** Ersetzt in allen Texten eines JSON-Objekts (Nachricht, Befehl, Fenster). Schlüssel und IDs bleiben unverändert. */
export function brandDeep(value) {
  if (!active || value == null) return value;
  if (typeof value === "string") return brandText(value);
  if (Array.isArray(value)) return value.map(v => brandDeep(v));
  // Interne Werte (IDs, Knopf-Kennungen, Links, Emoji-Namen) nie ändern; Farben (Zahl) nur beim Kovac-Lila.
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k,
    KEEP.has(k) ? v : (k === "color" || k === "accent_color") && v === BASE_NUMBER && BRAND_CUSTOM ? BRAND_NUMBER : brandDeep(v)]));
  return value;
}

let installed = false;
/** Einmal beim Start: alle ausgehenden Nachrichten und Fenster laufen durch Fam-Name und Fam-Farbe. */
export function installBrand() {
  if (installed || !active) return;
  installed = true;
  const resolve = MessagePayload.prototype.resolveBody;
  MessagePayload.prototype.resolveBody = function resolveBody(...args) {
    const result = resolve.apply(this, args);
    try {
      if (typeof this.body?.content === "string") this.body.content = brandText(this.body.content);
      if (Array.isArray(this.body?.embeds)) this.body.embeds = this.body.embeds.map(e => brandDeep(e));
      if (Array.isArray(this.body?.components)) this.body.components = this.body.components.map(c => brandDeep(c));
    } catch (error) { console.warn("Fam-Name konnte nicht eingesetzt werden:", error.message); }
    return result;
  };
  const toJSON = ModalBuilder.prototype.toJSON;
  ModalBuilder.prototype.toJSON = function brandedModal(...args) { return brandDeep(toJSON.apply(this, args)); };
}

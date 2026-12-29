import { BRAND_HEX, BRAND_NUMBER } from "./brand.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, SectionBuilder, ThumbnailBuilder, ContainerBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder } from "discord.js";

/**
 * Immobilien-Karte (Discord Components V2): großes Foto oben, Titel „Haus #…“, Standort, Infobereiche mit Trennlinien.
 * Anthrazit (Discord-Dunkel) mit violettem Akzent. Fehlende Angaben werden weggelassen bzw. als „Unbekannt“ gezeigt.
 */
// Streifen in der Fam-Farbe (Kovac-Blau bzw. BRAND_COLOR aus der .env). Übernommen von Zenin.
export const PROPERTY_ACCENT = BRAND_NUMBER;
const clean = value => String(value ?? "").replace(/[*_`~|>#@]/g, "").trim();

export function propertyCardPayload(house) {
  const number = clean(house.number);
  const info = [["Hausnummer", number ? `#${number}` : null], ["Besitzer", clean(house.owner) || "Noch keiner"], ["Status", clean(house.status) || null], ["Kategorie", clean(house.category) || null]]
    .filter(([, value]) => value);
  const container = new ContainerBuilder().setAccentColor(PROPERTY_ACCENT)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("# Familien Anwesen"));
  if (/^(https:\/\/|attachment:\/\/)\S+$/i.test(house.image ?? "")) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(house.image).setDescription(number ? `Haus #${number}` : "Immobilie")));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${number ? `Haus #${number}` : clean(house.title) || "Immobilie"}${house.location === null ? "" : `\n📍 ${clean(house.location) || "Standort unbekannt"}`}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Large))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(info.map(([label, value]) => `-# ${label.toUpperCase()}\n**${value}**`).join("\n\n")));
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/**
 * Unternehmens-Karte im gleichen Stil wie die Haus-Karte: „# Unternehmen“, Foto, Name, Route, dann Infobereiche.
 * image: https-URL oder „attachment://datei.png“ (Datei wird dann beim Senden mitgeschickt).
 */
export function businessCardPayload(business) {
  const name = clean(business.name) || "Unternehmen";
  const container = new ContainerBuilder().setAccentColor(PROPERTY_ACCENT)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("# Unternehmen"));
  const head = `## ${name}${business.route ? `\n📍 ${clean(String(business.route).replace(/->/g, "→"))}` : ""}`;
  const hasImage = /^(https:\/\/|attachment:\/\/)\S+$/i.test(business.image ?? "");
  // Kleines Foto rechts neben dem Namen (wie im Spiel) – kleine Vorlagen sehen so scharf aus statt aufgeblasen.
  if (hasImage && business.thumbnail) container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(head)).setThumbnailAccessory(new ThumbnailBuilder().setURL(business.image).setDescription(name)));
  else {
    if (hasImage) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(business.image).setDescription(name)));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(head));
  }
  const info = (business.info ?? []).filter(([, value]) => value);
  if (info.length) container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Large))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(info.map(([label, value, sub]) => `-# ${clean(label).toUpperCase()}\n**${clean(value)}**${sub ? `\n-# ${clean(sub)}` : ""}`).join("\n\n")));
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/**
 * Kleidungs-Karte im gleichen Stil: „# Familien-Kleidung“, darunter die Outfits nebeneinander (eine Bildergalerie,
 * links Männer, rechts Damen). Abschnitte ohne Bild stehen nur in der Überschrift.
 */
/** Fam-Farbe als Text: „RGB 87, 87, 87 · HEX #575757“. */
export function colorInfo(hex) {
  const h = String(hex ?? "").replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const [r, g, b] = [0, 2, 4].map(i => Number.parseInt(h.slice(i, i + 2), 16));
  return { rgb: `${r}, ${g}, ${b}`, hex: `#${h.toUpperCase()}` };
}

export function clothingCardPayload({ title = "Familien-Kleidung", sections = [], image = null, color = BRAND_HEX, colorName = null, swatch = null }) {
  const container = new ContainerBuilder().setAccentColor(PROPERTY_ACCENT)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${clean(title)}`));
  const famColor = colorInfo(color);
  const addColor = () => {
    if (!famColor) return;
    const text = `## 🎨 Fam-Farbe${colorName ? ` · ${clean(colorName)}` : ""}\n-# RGB\n\`\`\`\n${famColor.rgb}\n\`\`\`\n-# HEX\n\`\`\`\n${famColor.hex}\n\`\`\``;
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Large));
    if (/^(https:\/\/|attachment:\/\/)\S+$/i.test(swatch ?? "")) container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text)).setThumbnailAccessory(new ThumbnailBuilder().setURL(swatch).setDescription(famColor.hex)));
    else container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    // Knöpfe schicken den reinen Code (nur für dich sichtbar) – am Handy mit einem Druck kopierbar.
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("famcolor:hex").setLabel("HEX kopieren").setEmoji("📋").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("famcolor:rgb").setLabel("RGB kopieren").setEmoji("📋").setStyle(ButtonStyle.Secondary)));
  };
  // Fertiges Gesamtbild (beide Outfits nebeneinander, beschriftet) – dann keine Extra-Überschrift.
  if (/^(https:\/\/|attachment:\/\/)\S+$/i.test(image ?? "")) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(image).setDescription("Männer und Damen")));
    addColor();
    return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  }
  const withImage = sections.filter(section => /^(https:\/\/|attachment:\/\/)\S+$/i.test(section.image ?? ""));
  // Ohne Extra-Überschrift („Männer · Damen“): die Bilder selbst zeigen, was was ist; der Titel steht als Bildbeschreibung.
  if (sections.length && !withImage.length) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${sections.map(section => clean(section.title)).join("   ·   ")}`));
  if (withImage.length) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(withImage.map(section => new MediaGalleryItemBuilder().setURL(section.image).setDescription(clean(section.title)))));
  addColor();
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** Antwort auf die Knöpfe „HEX/RGB kopieren“: nur der Code, nur für die Person sichtbar. */
export function famColorReply(customId, color = BRAND_HEX) {
  const info = colorInfo(color);
  if (!info) return "Keine Fam-Farbe eingestellt.";
  return customId === "famcolor:rgb" ? info.rgb : info.hex;
}

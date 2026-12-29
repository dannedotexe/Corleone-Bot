import { MessageFlags } from "discord.js";
import { businessCardPayload, propertyCardPayload } from "../property-card.js";

/**
 * /karte haus · /karte unternehmen (Haus- und Unternehmens-Karte, übernommen von Zenin): postet die Karte im aktuellen
 * Channel. Das Foto wird als Datei mitgeschickt, damit es nicht verschwindet, wenn der ursprüngliche Link abläuft.
 */
const IMAGE = /^image\/(png|jpe?g|webp|gif)$/i;
async function imageFile(attachment, base) {
  if (!attachment) return null;
  if (!IMAGE.test(attachment.contentType ?? "") || attachment.size > 8 * 1024 * 1024) throw new Error("Bitte ein Bild (PNG, JPG, WEBP oder GIF, höchstens 8 MB) anhängen.");
  const res = await fetch(attachment.url).catch(() => null);
  if (!res?.ok) throw new Error("Das Bild konnte nicht geladen werden – bitte nochmal versuchen.");
  const ext = (/image\/(\w+)/.exec(attachment.contentType)?.[1] ?? "png").replace("jpeg", "jpg");
  const name = `${base}.${ext}`;
  return { file: { attachment: Buffer.from(await res.arrayBuffer()), name }, image: `attachment://${name}` };
}

/** „Gießen: XX:31 – XX:59 Uhr | Ernte: alle 2 Std.“ → [["Gießen","XX:31 – XX:59 Uhr"], …] */
export function parseInfo(text) {
  return String(text ?? "").split(/\s*\|\s*|\n/).map(part => part.split(/:(.*)/s).map(x => x?.trim())).filter(([label, value]) => label && value).slice(0, 12).map(([label, value]) => [label, value]);
}

export async function cardCommand(i, sub) {
  if (!i.channel?.send) return i.reply({ content: "Nur in einem Text-Channel möglich.", flags: MessageFlags.Ephemeral });
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    let payload, file;
    if (sub === "haus") {
      const number = i.options.getString("nummer", true);
      file = await imageFile(i.options.getAttachment("bild"), `haus-${number.replace(/\W+/g, "") || "foto"}`);
      payload = propertyCardPayload({ number, owner: i.options.getString("besitzer"), location: i.options.getString("standort") ?? null,
        status: i.options.getString("status"), category: i.options.getString("kategorie"), image: file?.image ?? null });
    } else {
      const name = i.options.getString("name", true);
      file = await imageFile(i.options.getAttachment("bild"), "unternehmen");
      payload = businessCardPayload({ name, route: i.options.getString("route"), info: parseInfo(i.options.getString("infos")),
        image: file?.image ?? null, thumbnail: i.options.getBoolean("kleines_bild") ?? false });
    }
    await i.channel.send({ ...payload, files: file ? [file.file] : [] });
    return i.editReply(`✅ ${sub === "haus" ? "Haus" : "Unternehmens"}-Karte gepostet.`);
  } catch (error) { return i.editReply(`❌ ${error.message}`); }
}

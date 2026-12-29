import { PermissionFlagsBits } from "discord.js";
import { BRAND_HEX } from "./brand.js";
import { getSetting, setSetting } from "./database.js";
import { clothingCardPayload } from "./property-card.js";
import { rankOfName } from "./rank-assign.js";

/**
 * Familien-Kleidung (übernommen von Zenin): Die Leitung (ab Rang CLOTHING_MIN_RANK, Standard 8) postet einfach Bilder
 * in den Kleidungs-Kanal (#familien-kleidung bzw. CHANNEL_CLOTHING) – der Bot baut daraus die Karte (Männer links,
 * Damen rechts, darunter die Fam-Farbe mit Kopier-Knöpfen) und löscht die gepostete Nachricht wieder.
 * 2 Bilder auf einmal → 1. = Männer, 2. = Damen. 1 Bild → Text mit „Damen/Frau“ = Damen, sonst Männer;
 * das jeweils andere Bild bleibt aus der bisherigen Karte erhalten.
 */
const KEY = "CLOTHING_CARD";
const isImage = a => /^image\//.test(a.contentType ?? "") || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(a.url ?? "");
const extOf = a => (/\.(png|jpe?g|webp|gif)/i.exec(a.name ?? a.url ?? "")?.[1] ?? "png").toLowerCase();
export const CLOTHING_CHANNEL_NAME = /kleidung|outfit|pr(?:ä|ae)senz/i;

async function download(attachment, name) {
  const res = await fetch(attachment.url).catch(() => null);
  if (!res?.ok) return null;
  const file = `${name}.${extOf(attachment)}`;
  return { file: { attachment: Buffer.from(await res.arrayBuffer()), name: file }, image: `attachment://${file}` };
}

/** Bilder einer Kleidungs-Karte: Anhänge, sonst die Bild-Links in den Komponenten (Components V2 liefert oft keine Anhänge). */
export function cardImages(card) {
  const out = [...(card?.attachments?.values?.() ?? [])].map(a => ({ name: a.name, url: a.url, contentType: a.contentType }));
  if (out.length) return out;
  const walk = (node, acc) => {
    if (!node || typeof node !== "object") return acc;
    const url = node.media?.url ?? node.url;
    if (typeof url === "string" && /^https:\/\//.test(url)) acc.push({ name: decodeURIComponent(new URL(url).pathname.split("/").pop() ?? ""), url });
    for (const value of Object.values(node)) if (value && typeof value === "object") walk(value, acc);
    return acc;
  };
  const json = (card?.components ?? []).map(c => (typeof c?.toJSON === "function" ? c.toJSON() : c));
  return walk(json, []).filter((v, i, all) => all.findIndex(o => o.url === v.url) === i);
}

/** Fam-Farbe der Kleidung/Autos: Einstellung CLOTHING_COLOR, sonst die Markenfarbe. */
export const clothingColor = config => (/^#?[0-9a-f]{6}$/i.test(String(config?.CLOTHING_COLOR ?? "")) ? `#${String(config.CLOTHING_COLOR).replace("#", "")}` : BRAND_HEX);

/** Karte (neu) posten: Männer links, Damen rechts, darunter die Fam-Farbe. Alte Karte wird erst gelöscht, wenn die neue steht. */
export async function postClothingCard({ db, config, channel, men, women }) {
  if (!men && !women) return null;
  const m = men ? await download(men, "maenner") : null;
  const w = women ? await download(women, "damen") : null;
  if ((men && !m) || (women && !w)) return null;
  const files = [m?.file, w?.file].filter(Boolean);
  const payload = clothingCardPayload({ sections: [{ title: "👔 Männer", image: m?.image ?? null }, { title: "👗 Damen", image: w?.image ?? null }],
    color: clothingColor(config), colorName: config?.CLOTHING_COLOR_NAME || null });
  const message = await channel.send({ ...payload, files });
  const [oldChannel, oldMessage] = String(getSetting(db, channel.guildId, KEY) ?? "").split(":");
  if (oldChannel === channel.id && oldMessage && oldMessage !== message.id) await channel.messages.delete(oldMessage).catch(() => {});
  setSetting(db, channel.guildId, KEY, `${channel.id}:${message.id}`);
  return message;
}

export async function handleClothingUpload({ db, config = {}, message }) {
  if (!message.guild || message.author?.bot) return false;
  // Kanal: eingestellt (CHANNEL_CLOTHING), sonst am Namen erkannt, oder dort, wo die Kleidungs-Karte schon steht.
  const cardChannel = String(getSetting(db, message.guildId, KEY) ?? "").split(":")[0];
  const inChannel = config.CHANNEL_CLOTHING ? message.channelId === config.CHANNEL_CLOTHING : CLOTHING_CHANNEL_NAME.test(message.channel?.name ?? "") || message.channelId === cardChannel;
  if (!inChannel) return false;
  const pics = [...message.attachments.values()].filter(isImage);
  if (!pics.length) return false;
  const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
  if (!member) return false;
  const rank = Math.max(0, ...[...member.roles.cache.values()].map(r => rankOfName(r?.name) ?? 0));
  const boss = rank >= (config.CLOTHING_MIN_RANK ?? 8) || message.guild.ownerId === member.id || member.permissions?.has?.(PermissionFlagsBits.Administrator);
  if (!boss) return false;
  // Bisherige Bilder aus der aktuellen Karte übernehmen.
  const [channelId, cardId] = String(getSetting(db, message.guildId, KEY) ?? "").split(":");
  const card = channelId === message.channelId && cardId ? await message.channel.messages.fetch(cardId).catch(() => null) : null;
  const old = card ? cardImages(card) : [];
  let men = old.find(a => /^maenner/.test(a.name)), women = old.find(a => /^damen/.test(a.name));
  if (pics.length >= 2) [men, women] = pics;
  else if (/dame|frau|female|weib/i.test(message.content ?? "")) women = pics[0];
  else men = pics[0];
  const posted = await postClothingCard({ db, config, channel: message.channel, men, women });
  if (posted) await message.delete().catch(() => {});
  return Boolean(posted);
}

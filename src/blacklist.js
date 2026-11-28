import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } from "discord.js";
import { accessGroups } from "./config.js";
import { audit, getSetting, setSetting } from "./database.js";
import { BRAND_COLOR } from "./presentation.js";
import { BlacklistError, createBlacklistService } from "./services/blacklist.js";

/**
 * Blacklist durchsetzen: Wer drauf steht, wird beim Beitreten (Discord-ID) bzw. beim Verifizieren (Ingame-ID)
 * sofort gekickt oder gebannt – je nach Eintrag. Die aktuelle Liste steht als eine Nachricht im Staff-Channel
 * CHANNEL_BLACKLIST und wird bei jeder Änderung bearbeitet.
 */
const POST_KEY = "BLACKLIST_POST";

export async function enforceBlacklist({ db, client, member, entry, via }) {
  if (!member || member.user?.bot || member.id === member.guild.ownerId) return { status: "skipped" };
  const reason = `Blacklist: ${entry.reason}`.slice(0, 500);
  await member.send(`⛔ Du stehst auf der Blacklist von **${member.guild.name}** und kannst dem Server nicht beitreten.`).catch(() => {});
  const ok = await (entry.action === "kick" ? member.kick(reason) : member.guild.members.ban(member.id, { reason })).then(() => true).catch(error => { console.warn("Blacklist:", error.message); return false; });
  audit(db, member.guild.id, client.user?.id ?? "system", ok ? "blacklist.enforced" : "blacklist.enforce_failed", member.id, { action: entry.action, via, name: entry.name ?? member.displayName });
  return { status: ok ? entry.action : "failed" };
}

/** Beitritt: per Discord-ID (und früherer Verifizierung) prüfen. */
export async function checkJoin({ db, client, member }) {
  const entry = createBlacklistService(db).match({ guildId: member.guild.id, userId: member.id });
  return entry ? enforceBlacklist({ db, client, member, entry, via: "beitritt" }) : null;
}

/** Nach dem Verifizieren: Ingame-ID prüfen (die ist erst jetzt bekannt). */
export async function checkVerified({ db, client, guild, userId, ingameId }) {
  const entry = createBlacklistService(db).match({ guildId: guild.id, userId, ingameId });
  if (!entry) return null;
  const member = await guild.members.fetch(userId).catch(() => null);
  return enforceBlacklist({ db, client, member, entry, via: "verifizierung" });
}

/** Direkt nach dem Eintragen: ist die Person schon auf dem Server? Dann sofort durchsetzen. */
export async function enforceExisting({ db, client, guild, entry }) {
  let userId = entry.user_id;
  if (!userId && entry.ingame_id) userId = db.prepare("SELECT user_id FROM member_verifications WHERE guild_id=? AND ingame_id=?").get(guild.id, entry.ingame_id)?.user_id ?? null;
  if (!userId) return null;
  const member = await guild.members.fetch(userId).catch(() => null);
  return member ? enforceBlacklist({ db, client, member, entry, via: "eingetragen" }) : null;
}

export function blacklistPayload(entries) {
  const lines = entries.map(e => `⛔ **${e.name || "Unbekannt"}**${e.ingame_id ? ` · ID \`${e.ingame_id}\`` : ""}${e.user_id ? ` · <@${e.user_id}>` : ""}\n　└ ${e.reason} · ${e.action === "kick" ? "Kick" : "Bann"} · <t:${Math.floor(Date.parse(e.created_at) / 1000)}:d>`);
  const intro = "**Vor dem Einladen:** auf **🔎 ID prüfen** klicken und die Ingame-ID eingeben (oder die ID einfach hier reinschreiben).\nSperren und entsperren darf die Leitung. Geprüft wird nur über IDs.\n\n";
  let text = intro, shown = 0;
  for (const line of lines) { if (text.length + line.length + 1 > 3900) break; text += `${line}\n`; shown++; }
  if (!lines.length) text += "*Niemand auf der Blacklist.*";
  const embed = new EmbedBuilder().setColor(BRAND_COLOR).setAuthor({ name: "CORLEONE  •  BLACKLIST" }).setTitle(`⛔ Blacklist-Check (${entries.length} gesperrt)`)
    .setDescription(text).setFooter({ text: `${shown < entries.length ? `+${entries.length - shown} weitere auf der Website · ` : ""}aktualisiert sich automatisch` }).setTimestamp();
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("bl:check").setLabel("ID prüfen").setEmoji("🔎").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("bl:add").setLabel("Sperren").setEmoji("⛔").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("bl:remove").setLabel("Entsperren").setEmoji("✅").setStyle(ButtonStyle.Secondary));
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

const input = (id, label, { required = false, max = 20, placeholder = "", style = TextInputStyle.Short, value } = {}) => {
  const field = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
  if (placeholder) field.setPlaceholder(placeholder);
  if (value) field.setValue(value);
  return new ActionRowBuilder().addComponents(field);
};
const isLeader = (i, config) => (config.BOT_OWNER_IDS ?? []).includes(i.user.id) || accessGroups(config).leaders.some(id => i.member?.roles?.cache?.has(id));
const parseId = raw => { const t = String(raw ?? "").trim().replace(/^<@!?(\d+)>$/, "$1"); return /^\d{17,20}$/.test(t) ? { userId: t } : /^\d{1,10}$/.test(t) ? { ingameId: t } : null; };

/** Knöpfe und Formulare des Blacklist-Panels (customId „bl:…“). Rechte werden hier serverseitig geprüft. */
export async function handleBlacklistInteraction({ i, db, client, config }) {
  const [, action, step] = i.customId.split(":"), service = createBlacklistService(db);
  const ephemeral = content => (i.deferred || i.replied ? i.editReply({ content }) : i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }));
  if (i.isButton()) {
    if (action !== "check" && !isLeader(i, config)) return ephemeral("Sperren und entsperren darf nur die Leitung.");
    const modal = new ModalBuilder().setCustomId(`bl:m:${action}`);
    if (action === "check") modal.setTitle("Blacklist prüfen").addComponents(input("id", "Ingame-ID oder Discord-ID", { required: true, placeholder: "z. B. 4711" }));
    else if (action === "add") modal.setTitle("Person sperren").addComponents(
      input("ingame", "Ingame-ID", { placeholder: "z. B. 4711" }), input("discord", "Discord-ID (optional)", { placeholder: "17–20 Ziffern" }),
      input("reason", "Grund", { required: true, max: 300, style: TextInputStyle.Paragraph }), input("name", "Name (nur Notiz)", { max: 80 }),
      input("kind", "Bann oder Kick", { max: 4, value: "bann", placeholder: "bann / kick" }));
    else modal.setTitle("Person entsperren").addComponents(input("id", "Ingame-ID oder Discord-ID", { required: true }));
    return i.showModal(modal);
  }
  if (!i.isModalSubmit() || action !== "m") return null;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const field = id => { try { return i.fields.getTextInputValue(id); } catch { return ""; } };
  if (step === "check") {
    const id = parseId(field("id"));
    if (!id) return ephemeral("Bitte eine Ingame-ID (nur Ziffern) oder Discord-ID eingeben.");
    const entry = service.match({ guildId: i.guildId, ...id });
    const label = id.ingameId ? `Ingame-ID **${id.ingameId}**` : `<@${id.userId}>`;
    return ephemeral(entry ? `⛔ ${label} steht auf der **Blacklist** – nicht einladen!\nGrund: ${entry.reason}${entry.name ? ` · Notiz: ${entry.name}` : ""}` : `✅ ${label} steht **nicht** auf der Blacklist.`);
  }
  if (!isLeader(i, config)) return ephemeral("Sperren und entsperren darf nur die Leitung.");
  try {
    if (step === "add") {
      const kind = /kick/i.test(field("kind")) ? "kick" : "ban";
      const entry = service.add({ guildId: i.guildId, userId: field("discord"), ingameId: field("ingame"), name: field("name"), reason: field("reason"), action: kind, actorId: i.user.id });
      const r = await enforceExisting({ db, client, guild: i.guild, entry }).catch(() => null);
      await refreshBlacklistPost({ db, client, config }).catch(() => {});
      return ephemeral(`⛔ Gesperrt.${r?.status === "ban" || r?.status === "kick" ? ` Die Person war auf dem Server und wurde ${r.status === "ban" ? "gebannt" : "gekickt"}.` : ""}`);
    }
    const id = parseId(field("id"));
    const entry = id && service.match({ guildId: i.guildId, ...id });
    if (!entry) return ephemeral("Diese ID steht nicht auf der Blacklist.");
    service.remove({ guildId: i.guildId, id: entry.id, actorId: i.user.id });
    await refreshBlacklistPost({ db, client, config }).catch(() => {});
    return ephemeral("✅ Entsperrt. Ein bestehender Bann in Discord bleibt – den hebst du in den Servereinstellungen auf.");
  } catch (error) { if (error instanceof BlacklistError) return ephemeral(`❌ ${error.message}`); throw error; }
}

/** Liste im Staff-Channel posten bzw. bearbeiten (nie doppelt). */
export async function refreshBlacklistPost({ db, client, config }) {
  const guildId = config.DISCORD_GUILD_ID, channelId = config.CHANNEL_BLACKLIST;
  if (!guildId || !channelId) return null;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) return null;
  const payload = blacklistPayload(createBlacklistService(db).active(guildId));
  const [storedChannel, storedMessage] = String(getSetting(db, guildId, POST_KEY) ?? "").split(":");
  if (storedChannel === channelId && storedMessage) {
    const message = await channel.messages.fetch(storedMessage).catch(() => null);
    if (message && await message.edit(payload).then(() => true).catch(() => false)) return "updated";
  }
  const sent = await channel.send(payload).catch(() => null);
  if (sent) setSetting(db, guildId, POST_KEY, `${channel.id}:${sent.id}`);
  return sent ? "posted" : null;
}

/**
 * #blacklist-check: Vor dem Einladen die ID in den Channel schreiben – der Bot antwortet ✅/⛔. Erkannt werden
 * Ingame-ID (nur Ziffern, bis 10 Stellen), Discord-ID (17–20 Ziffern) oder eine @Erwähnung. Frage und Antwort
 * verschwinden nach 2 Minuten wieder, damit die Liste oben im Channel sichtbar bleibt.
 */
export async function handleBlacklistCheck({ db, config, message, keepMs = 120_000 }) {
  if (!config.CHANNEL_BLACKLIST || message.channelId !== config.CHANNEL_BLACKLIST) return null;
  const text = String(message.content ?? "").trim();
  const mention = /^<@!?(\d{17,20})>$/.exec(text)?.[1] ?? null;
  const userId = mention ?? (/^\d{17,20}$/.test(text) ? text : null), ingameId = !userId && /^\d{1,10}$/.test(text) ? text : null;
  if (!userId && !ingameId) return null;
  const entry = createBlacklistService(db).match({ guildId: message.guildId, userId, ingameId });
  const label = ingameId ? `Ingame-ID **${ingameId}**` : `<@${userId}>`;
  const reply = entry
    ? `⛔ ${label} steht auf der **Blacklist** – nicht einladen!\nGrund: ${entry.reason}${entry.name ? ` · Notiz: ${entry.name}` : ""} · seit <t:${Math.floor(Date.parse(entry.created_at) / 1000)}:d>`
    : `✅ ${label} steht **nicht** auf der Blacklist.`;
  const sent = await message.reply({ content: reply, allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
  if (keepMs) setTimeout(() => { void message.delete().catch(() => {}); void sent?.delete().catch(() => {}); }, keepMs).unref?.();
  return entry ? "blacklisted" : "clear";
}

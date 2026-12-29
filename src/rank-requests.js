import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, StringSelectMenuBuilder } from "discord.js";
import { audit, getSetting, setSetting } from "./database.js";
import { BRAND_COLOR } from "./presentation.js";
import { RankAssignError, assignLimit, assignRank, parseLimits, rankOfName } from "./rank-assign.js";

/**
 * Rang-Anfrage wie bei Zenin (Channel CHANNEL_RANK_REQUEST, z. B. #rang-vergabe): Knopf „Rang anfragen“ → Anfrage-Karte
 * mit Rang-Auswahl (1–9 oder „Freund“) im selben Channel. Wer was vergeben darf, regelt RANK_ASSIGN_LIMITS – genau wie
 * bei /rang und im Discord-Menü; der alte Rang fliegt raus. „Freund“ ersetzt einen Rang (Freund und Rang schließen sich aus).
 * Familienrolle, Konto und Logbücher folgen über die normalen Rollen-Events. Nur Verifizierte dürfen anfragen,
 * erledigte Karten verschwinden nach kurzer Zeit. Rechte werden serverseitig geprüft. customId: „rankreq:…“.
 */
export const RANK_REQUEST_PANEL_KEY = "PANEL_RANK_REQUEST";
const OPEN = userId => `RANKREQ_OPEN_${userId}`;
const MAX_PICK = 9;
const FRIEND = /^[\s|]*freund(e)?$/i;
const CLOSED_DELETE_MS = 15_000;
const deleteLater = message => setTimeout(() => message?.delete?.().catch(() => {}), CLOSED_DELETE_MS).unref?.();
const plain = name => String(name).replace(/^[\s|]*\d{1,2}\s*-\s*/, "").trim() || name;
const findFriendRole = roles => [...roles.values()].find(r => r && !r.managed && FRIEND.test(r.name)) ?? null;
const isOwner = (member, config) => (config.BOT_OWNER_IDS ?? []).includes(member.id) || member.guild?.ownerId === member.id;
const highestRank = member => Math.max(0, ...[...member.roles.cache.values()].map(r => rankOfName(r?.name) ?? 0));
/** Kleinster Rang, der überhaupt Ränge vergeben darf (für den Hinweis auf der Karte). */
const leadFrom = config => Math.min(...[...parseLimits(config.RANK_ASSIGN_LIMITS)].filter(([, max]) => max > 0).map(([rank]) => rank), 99);

/** Rang-Rollen 1–9 (je Nummer eine), höchste zuerst. */
function rankChoices(roles) {
  const byRank = new Map();
  for (const role of [...roles.values()].sort((a, b) => (b.position ?? 0) - (a.position ?? 0))) {
    const n = rankOfName(role?.name);
    if (n >= 1 && n <= MAX_PICK && !role.managed && !byRank.has(n)) byRank.set(n, role);
  }
  return [...byRank.entries()].sort((a, b) => b[0] - a[0]);
}

export function rankRequestPanel() {
  const embed = new EmbedBuilder().setColor(BRAND_COLOR).setAuthor({ name: "KOVAC  •  RANG-VERGABE" }).setTitle("🏅 Rang anfragen")
    .setDescription("Du bist neu in der Familie oder brauchst deinen Rang?\nDrück auf den Knopf – die Leitung vergibt ihn dann direkt.");
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("rankreq:open").setLabel("Rang anfragen").setEmoji("🏅").setStyle(ButtonStyle.Primary))] };
}

export async function requestCard({ guild, userId, config = {} }) {
  const roles = await guild.roles.fetch();
  const options = rankChoices(roles).map(([n, role]) => ({ label: `${n} – ${plain(role.name)}`.slice(0, 100), value: role.id }));
  const friend = findFriendRole(roles);
  if (friend) options.push({ label: "Freund (kein Familien-Rang)", value: friend.id, emoji: "🤝" });
  const from = leadFrom(config);
  const embed = new EmbedBuilder().setColor(BRAND_COLOR).setTitle("🏅 Rang-Anfrage").setDescription(`<@${userId}> möchte einen Rang.`)
    .setFooter({ text: from < 99 ? `KOVAC  •  LEITUNG AB RANG ${from}` : "KOVAC  •  LEITUNG" }).setTimestamp();
  const rows = [];
  if (options.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rankreq:pick:${userId}`).setPlaceholder("Rang oder Freund auswählen …").addOptions(options.slice(0, 25))));
  rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`rankreq:deny:${userId}`).setLabel("Ablehnen").setStyle(ButtonStyle.Secondary)));
  return { embeds: [embed], components: rows, allowedMentions: { users: [userId] } };
}

/** Beim Start: erledigte Anfrage-Karten (ohne Knöpfe) im Channel aufräumen, damit er nicht überfüllt. */
export async function sweepClosedRequests({ db, client, config }) {
  if (!config.CHANNEL_RANK_REQUEST) return 0;
  const channel = await client.channels.fetch(config.CHANNEL_RANK_REQUEST).catch(() => null);
  const recent = await channel?.messages?.fetch({ limit: 100 }).catch(() => null);
  const [, panelId] = String(getSetting(db, config.DISCORD_GUILD_ID, RANK_REQUEST_PANEL_KEY) ?? "").split(":");
  let removed = 0;
  for (const m of recent?.values() ?? []) {
    if (m.author?.id === client.user?.id && m.id !== panelId && !m.components?.length && m.embeds?.[0]?.title?.includes("Rang-Anfrage")) { await m.delete().catch(() => {}); removed++; }
  }
  return removed;
}

/** Person hat den Server verlassen: ihre offene Rang-Anfrage-Karte löschen. true = Karte entfernt. */
export async function dropRequestOnLeave({ db, guild, userId, config }) {
  const messageId = getSetting(db, guild.id, OPEN(userId));
  if (!messageId) return false;
  setSetting(db, guild.id, OPEN(userId), "");
  const [panelChannel] = String(getSetting(db, guild.id, RANK_REQUEST_PANEL_KEY) ?? "").split(":");
  const channelId = config?.CHANNEL_RANK_REQUEST || panelChannel;
  const channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null;
  const message = channel?.messages ? await channel.messages.fetch(messageId).catch(() => null) : null;
  if (!message) return false;
  await message.delete().catch(() => {});
  audit(db, guild.id, userId, "rank_request.removed_on_leave", userId, {});
  return true;
}

/** Beim Start: offene Anfragen von Leuten, die nicht mehr auf dem Server sind, entfernen. */
export async function dropLeftRequests({ db, guild, config }) {
  const rows = db.prepare("SELECT key FROM guild_settings WHERE guild_id=? AND key LIKE 'RANKREQ_OPEN_%' AND value<>''").all(guild.id);
  let removed = 0;
  for (const { key } of rows) {
    const userId = key.slice("RANKREQ_OPEN_".length);
    const member = await guild.members.fetch(userId).catch(error => (error?.code === 10007 ? null : undefined));
    if (member === null && await dropRequestOnLeave({ db, guild, userId, config })) removed++;
  }
  return removed;
}

export async function handleRankRequestInteraction({ i, db, config }) {
  const [, action, userId] = i.customId.split(":");
  const reply = content => (i.deferred || i.replied ? i.followUp({ content, flags: MessageFlags.Ephemeral }) : i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }));
  const guild = i.guild;
  if (!guild) return reply("Nur auf dem Server möglich.");

  if (action === "open") {
    const member = i.member?.roles?.cache ? i.member : await guild.members.fetch(i.user.id);
    const verified = Boolean(db.prepare("SELECT 1 FROM member_verifications WHERE guild_id=? AND user_id=?").get(guild.id, i.user.id))
      || (config.ROLE_VERIFIED ?? []).some(id => member.roles.cache.has(id));
    if (!isOwner(member, config) && !verified) return reply("Du musst dich zuerst verifizieren, dann kannst du einen Rang anfragen.");
    const open = getSetting(db, guild.id, OPEN(i.user.id));
    if (open && await i.channel.messages.fetch(open).catch(() => null)) return reply("Du hast schon eine offene Rang-Anfrage – die Leitung kümmert sich darum.");
    const message = await i.channel.send(await requestCard({ guild, userId: i.user.id, config }));
    setSetting(db, guild.id, OPEN(i.user.id), message.id);
    audit(db, guild.id, i.user.id, "rank_request.created", i.user.id, {});
    return reply("✅ Deine Rang-Anfrage ist raus. Die Leitung vergibt dir gleich deinen Rang.");
  }

  // Ab hier nur, wer laut RANK_ASSIGN_LIMITS Ränge vergeben darf (oder Bot-Owner/Server-Besitzer).
  const actor = await guild.members.fetch(i.user.id);
  const owner = isOwner(actor, config);
  if (!owner && !assignLimit(highestRank(actor), parseLimits(config.RANK_ASSIGN_LIMITS))) {
    const from = leadFrom(config);
    return reply(`Ränge vergeben darf nur die Leitung${from < 99 ? ` (ab Rang ${from})` : ""}.`);
  }
  const target = await guild.members.fetch(userId).catch(() => null);
  const close = async (text, color) => {
    setSetting(db, guild.id, OPEN(userId), "");
    const embed = EmbedBuilder.from(i.message.embeds[0]).setColor(color).setDescription(text);
    await i.update({ embeds: [embed], components: [] });
    deleteLater(i.message);
  };

  if (action === "deny") {
    audit(db, guild.id, i.user.id, "rank_request.denied", userId, {});
    return close(`<@${userId}> – Anfrage abgelehnt von <@${i.user.id}>.`, 0x8e8e93);
  }
  if (action === "pick" && i.isStringSelectMenu()) {
    if (!target) return close(`<@${userId}> ist nicht mehr auf dem Server.`, 0x8e8e93);
    const roles = await guild.roles.fetch();
    const roleId = i.values[0];
    const friend = findFriendRole(roles);
    const isFriend = friend && roleId === friend.id;
    const entry = isFriend ? null : rankChoices(roles).find(([, role]) => role.id === roleId);
    if (!isFriend && !entry) return reply("Dieser Rang kann hier nicht vergeben werden.");
    try {
      // Freund: alle Rang-Rollen weg (gleiche Grenzen wie beim Rang), dann die Freund-Rolle dazu.
      const result = await assignRank({ guild, actor, target, rank: isFriend ? 0 : entry[0], config, isOwner: owner });
      if (isFriend && !target.roles.cache.has(friend.id)) await target.roles.add(friend.id, `Rang-Anfrage: Freund von ${i.user.tag}`);
      audit(db, guild.id, i.user.id, "rank_request.granted", userId, { roleId, rank: isFriend ? null : entry[0], friend: Boolean(isFriend), from: result.from });
      return close(isFriend ? `✅ <@${userId}> ist jetzt **Freund** – vergeben von <@${i.user.id}>.` : `✅ <@${userId}> hat jetzt **${entry[1].name}** – vergeben von <@${i.user.id}>.`, 0x30d158);
    } catch (error) {
      if (error instanceof RankAssignError) return reply(`❌ ${error.message}`);
      console.warn("Rang-Anfrage:", error.message);
      return reply("❌ Rang konnte nicht vergeben werden – steht die Bot-Rolle über den Rang-Rollen?");
    }
  }
  return reply("Unbekannte Aktion.");
}

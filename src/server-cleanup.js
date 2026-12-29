import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags, ModalBuilder, PermissionFlagsBits, SnowflakeUtil, TextInputBuilder, TextInputStyle } from "discord.js";
import { audit } from "./database.js";

/**
 * Server aufräumen (/einstellungen aufraeumen): erst Vorschau, dann nach Bestätigung mit „AUFRÄUMEN“ ausführen.
 * 1) Namen einheitlich: Kategorien „📌 | INFORMATION“, Text-Channels „👋┃willkommen“, Sprach-Channels „🔊 | Talk 1“.
 *    Vorhandene Emojis bleiben, sonst passendes Emoji nach Name (Rückfall 💬 / 🔊 / 📁).
 * 2) Unnötige Channels endgültig löschen: Text-Channels ohne Nachricht seit `days` Tagen, die keiner Bot-Funktion
 *    zugeordnet sind, und danach leere Kategorien. Nie gelöscht: zugeordnete Channels (Einstellungen CHANNEL_*),
 *    Ticket-Kategorien samt Inhalt, Foren (Logbücher), Sprach-Channels, Regel-/System-Channels von Discord und
 *    Info-Channels (Name mit regel, info, ankündigung, wichtig, guide) – die werden auch nicht geleert.
 * 3) Nachrichten leeren (optional): in allen übrigen Text-Channels Nachrichten von Mitgliedern löschen. Bleiben:
 *    Nachrichten des Bots (Panels, Karten, Logs) und angepinnte Nachrichten. Tickets und Foren bleiben unberührt.
 * Nur Server-Inhaber, Bot-Owner und Administratoren. Alles wird protokolliert.
 */
const EMOJI = /^\s*((?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier})*\uFE0F?)/u;
// Vorne Emoji und Trenner weg, hinten Trenner weg: „📌・information“, „| info |“ → „information“, „info“.
export const baseName = name => String(name ?? "").normalize("NFKC").replace(EMOJI, "").replace(/^[\s|┃│・•·:\-_.]+/u, "").replace(/[\s|┃│・•·:\-_.]+$/u, "").trim();
const word = name => baseName(name).toLowerCase();
const CATEGORY_EMOJI = [[/willkommen|welcome|start/, "👋"], [/info/, "📌"], [/event/, "🎉"], [/support|ticket/, "🎫"], [/staff|leitung|high ?rank|team/, "⭐"], [/log/, "📋"],
  [/finanz|konto|geld/, "💰"], [/familie|fam\b/, "👨‍👩‍👦"], [/chat|lounge|community|allgemein/, "💬"], [/talk|voice|sprach|funk/, "🔊"], [/archiv/, "📦"], [/organisa/, "🗂️"]];
const CHANNEL_EMOJI = [[/^willkommen|welcome/, "👋"], [/regel/, "📜"], [/rang-?vergabe/, "🎖️"], [/rang-?übersicht|ränge|rangliste/, "🏆"], [/ankündigung|announce/, "📢"],
  [/kleidung|outfit/, "👕"], [/unternehmen|business/, "🏢"], [/anwesen|haus|immobil/, "🏠"], [/abmeld/, "📝"], [/sanktion/, "⚖️"], [/auszahl|guthaben|konto/, "💰"],
  [/verifiz|neue-?spieler/, "✅"], [/event-?check/, "🏁"], [/event-?anmeld|anmeld/, "✍️"], [/event/, "📅"], [/blacklist/, "⛔"], [/bewerb/, "📄"], [/antr/, "📝"],
  [/ticket/, "🎫"], [/command|befehl|bot/, "🤖"], [/log/, "📋"], [/giveaway/, "🎁"], [/umfrage|abstimm|poll/, "📊"], [/clip|highlight|media|bild/, "🎬"],
  [/staff|leitung|team/, "⭐"], [/vorschl/, "💡"], [/aktivit/, "📆"], [/chat|talk/, "💬"]];
const pick = (list, name) => list.find(([re]) => re.test(word(name)))?.[1] ?? null;
const isText = c => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement;
const isVoice = c => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice;

/** Neuer Name im Kovac-Format (oder null, wenn er schon passt bzw. nichts Sinnvolles übrig bleibt). */
export function tidyName(channel) {
  const base = baseName(channel.name);
  if (!base) return null;
  const emoji = EMOJI.exec(String(channel.name).normalize("NFKC"))?.[1]?.trim();
  let next;
  if (channel.type === ChannelType.GuildCategory) next = `${emoji || pick(CATEGORY_EMOJI, base) || "📁"} | ${base.toLocaleUpperCase("de-DE")}`;
  else if (isVoice(channel)) next = `${emoji || "🔊"} | ${base}`;
  else if (isText(channel) || channel.type === ChannelType.GuildForum) next = `${emoji || pick(CHANNEL_EMOJI, base) || "💬"}┃${base.toLocaleLowerCase("de-DE").replace(/\s+/g, "-")}`;
  else return null;
  next = next.slice(0, 100);
  return next === channel.name ? null : next;
}

/** IDs, die einer Bot-Funktion zugeordnet sind (alle Einstellungen CHANNEL_*). */
export function boundChannelIds(config) {
  const ids = new Set();
  for (const [key, value] of Object.entries(config ?? {})) if (key.startsWith("CHANNEL_")) for (const id of [value].flat()) if (/^\d{17,20}$/.test(String(id ?? ""))) ids.add(String(id));
  return ids;
}

const INFO = /regel|rules|info|ankündig|announce|wichtig|guide|faq/;
const lastActivity = c => (c.lastMessageId ? Number(SnowflakeUtil.timestampFrom(c.lastMessageId)) : 0);

/** Plan berechnen, ohne etwas zu ändern. */
export async function planCleanup({ guild, config, days = 30, clearMessages = true, now = Date.now() }) {
  const channels = [...(await guild.channels.fetch()).values()].filter(c => c && !c.isThread?.());
  const bound = boundChannelIds(config);
  const protectedIds = new Set([guild.rulesChannelId, guild.publicUpdatesChannelId, guild.systemChannelId, guild.safetyAlertsChannelId].filter(Boolean));
  const ticketCategories = new Set([config.CHANNEL_TICKET_CATEGORY, config.CHANNEL_TICKET_CLOSED_CATEGORY].filter(Boolean));
  const inTickets = c => ticketCategories.has(c.id) || ticketCategories.has(c.parentId) || /ticket/i.test(word(channels.find(p => p.id === c.parentId)?.name ?? ""));
  const isInfo = c => INFO.test(word(c.name));
  const keep = c => bound.has(c.id) || protectedIds.has(c.id) || inTickets(c) || isInfo(c);
  const cutoff = now - days * 86_400_000;
  const remove = channels.filter(c => isText(c) && !keep(c) && lastActivity(c) < cutoff);
  const removed = new Set(remove.map(c => c.id));
  // Kategorien, in denen danach nichts mehr liegt.
  for (const cat of channels.filter(c => c.type === ChannelType.GuildCategory && !keep(c)))
    if (!channels.some(c => c.parentId === cat.id && !removed.has(c.id))) { remove.push(cat); removed.add(cat.id); }
  const rename = channels.filter(c => !removed.has(c.id)).map(c => ({ channel: c, to: tidyName(c) })).filter(r => r.to);
  const clear = clearMessages ? channels.filter(c => isText(c) && !removed.has(c.id) && !inTickets(c) && !isInfo(c) && !protectedIds.has(c.id)) : [];
  return { rename, remove, clear, days, clearMessages };
}

const label = c => `${c.type === ChannelType.GuildCategory ? "📁" : isVoice(c) ? "🔊" : "#"} ${c.name}`;
export function planText(plan) {
  const lines = [`Server aufräumen – Vorschau (ungenutzt = keine Nachricht seit ${plan.days} Tagen)`, ""];
  lines.push(`UMBENENNEN (${plan.rename.length})`, ...plan.rename.map(r => `  ${label(r.channel)}  →  ${r.to}`), "");
  lines.push(`ENDGÜLTIG LÖSCHEN (${plan.remove.length})`, ...plan.remove.map(c => `  ${label(c)}${c.lastMessageId ? `  (letzte Nachricht ${new Date(lastActivity(c)).toLocaleDateString("de-DE")})` : "  (nie benutzt)"}`), "");
  lines.push(plan.clearMessages ? `NACHRICHTEN LEEREN in ${plan.clear.length} Channels (Bot-Nachrichten und angepinnte bleiben)` : "NACHRICHTEN: bleiben", ...plan.clear.map(c => `  ${label(c)}`));
  return lines.join("\n");
}

const MAX_SINGLE_DELETES = 400; // pro Channel: ältere Nachrichten (> 14 Tage) einzeln löschen, Rest beim nächsten Mal
/** Nachrichten eines Channels löschen (außer vom Bot und angepinnten). limit = höchstens so viele neueste Nachrichten prüfen. */
export async function clearChannel(channel, botId, limit = 5000) {
  let deleted = 0, before, singles = 0, seen = 0;
  for (let round = 0; round < 50 && seen < limit; round++) {
    const batch = await channel.messages.fetch({ limit: Math.min(100, limit - seen), ...(before ? { before } : {}) }).catch(() => null);
    if (!batch?.size) break;
    seen += batch.size;
    before = batch.last().id;
    const victims = [...batch.values()].filter(m => m.author?.id !== botId && !m.pinned && !m.system);
    const young = victims.filter(m => Date.now() - m.createdTimestamp < 13.5 * 86_400_000);
    if (young.length > 1) deleted += (await channel.bulkDelete(young.map(m => m.id), true).catch(() => null))?.size ?? 0;
    else if (young.length === 1) deleted += await young[0].delete().then(() => 1).catch(() => 0);
    for (const m of victims.filter(v => !young.includes(v))) {
      if (singles >= MAX_SINGLE_DELETES) return { deleted, more: true };
      singles++; deleted += await m.delete().then(() => 1).catch(() => 0);
    }
  }
  return { deleted, more: false };
}

/** Plan ausführen. Gibt einen Bericht zurück. */
export async function applyCleanup({ db, guild, config, days, clearMessages, actorId, reason = "Server aufräumen" }) {
  const plan = await planCleanup({ guild, config, days, clearMessages });
  const report = { renamed: 0, removed: 0, cleared: 0, messages: 0, more: [], failed: [] };
  for (const c of plan.remove.filter(c => c.type !== ChannelType.GuildCategory)) await c.delete(reason).then(() => report.removed++).catch(e => report.failed.push(`${c.name}: ${e.message}`));
  for (const c of plan.remove.filter(c => c.type === ChannelType.GuildCategory)) await c.delete(reason).then(() => report.removed++).catch(e => report.failed.push(`${c.name}: ${e.message}`));
  for (const { channel, to } of plan.rename) await channel.setName(to, reason).then(() => report.renamed++).catch(e => report.failed.push(`${channel.name}: ${e.message}`));
  for (const c of plan.clear) {
    const r = await clearChannel(c, guild.client?.user?.id).catch(e => { report.failed.push(`${c.name}: ${e.message}`); return null; });
    if (!r) continue;
    report.cleared++; report.messages += r.deleted;
    if (r.more) report.more.push(c.name);
  }
  audit(db, guild.id, actorId, "admin.server_cleanup", null, { renamed: report.renamed, removed: report.removed, cleared: report.cleared, messages: report.messages, errors: report.failed.length });
  return report;
}

const allowed = (i, config) => i.guild?.ownerId === i.user.id || (config.BOT_OWNER_IDS ?? []).includes(i.user.id) || i.memberPermissions?.has?.(PermissionFlagsBits.Administrator);
const CONFIRM = "AUFRÄUMEN";

/** /einstellungen aufraeumen: Vorschau als Datei + Knopf „Jetzt aufräumen“. */
export async function cleanupCommand(i, config) {
  if (!allowed(i, config)) return i.reply({ content: "Nur Server-Inhaber, Bot-Owner oder Administratoren.", flags: MessageFlags.Ephemeral });
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const days = i.options.getInteger("tage") ?? 30, clearMessages = i.options.getBoolean("nachrichten") ?? true;
  const plan = await planCleanup({ guild: i.guild, config, days, clearMessages });
  const file = new AttachmentBuilder(Buffer.from(planText(plan), "utf8"), { name: "aufraeumen-vorschau.txt" });
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`cleanup:go:${days}:${clearMessages ? 1 : 0}`).setLabel("Jetzt aufräumen").setEmoji("🧹").setStyle(ButtonStyle.Danger));
  return i.editReply({ content: `**Vorschau** (noch nichts geändert) – Details in der Datei:\n✏️ ${plan.rename.length} umbenennen · 🗑️ ${plan.remove.length} **endgültig löschen** · 🧽 ${clearMessages ? `${plan.clear.length} Channels leeren (Bot-Nachrichten und angepinnte bleiben)` : "Nachrichten bleiben"}\n\nZugeordnete Bot-Channels, Tickets, Foren, Sprach-Channels und Info-Channels (Regeln, Infos, Ankündigungen) werden nie gelöscht oder geleert. Gelöschtes ist **nicht** wiederherstellbar.`, files: [file], components: [row] });
}

/** Knopf → Bestätigungsfenster („AUFRÄUMEN“ eintippen) → ausführen. */
export async function handleCleanupInteraction({ i, db, config }) {
  if (!allowed(i, config)) return i.reply({ content: "Nur Server-Inhaber, Bot-Owner oder Administratoren.", flags: MessageFlags.Ephemeral });
  const [, action, d, m] = i.customId.split(":");
  const days = Math.min(365, Math.max(1, Number(d) || 30)), clearMessages = m === "1";
  if (action === "go" && i.isButton?.()) {
    return i.showModal(new ModalBuilder().setCustomId(`cleanup:confirm:${days}:${clearMessages ? 1 : 0}`).setTitle("Server aufräumen")
      .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("word").setLabel(`Zum Bestätigen „${CONFIRM}“ eintippen`).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20))));
  }
  if (action === "confirm" && i.isModalSubmit?.()) {
    if (i.fields.getTextInputValue("word").trim().toLocaleUpperCase("de-DE") !== CONFIRM) return i.reply({ content: "Abgebrochen – Bestätigungswort stimmte nicht. Es wurde nichts geändert.", flags: MessageFlags.Ephemeral });
    await i.reply({ content: "🧹 Aufräumen läuft … das kann ein paar Minuten dauern. Du bekommst den Bericht per DM.", flags: MessageFlags.Ephemeral });
    const user = i.user;
    void applyCleanup({ db, guild: i.guild, config, days, clearMessages, actorId: user.id }).then(r => user.send([
      "🧹 **Server aufgeräumt**", `✏️ ${r.renamed} umbenannt · 🗑️ ${r.removed} gelöscht · 🧽 ${r.messages} Nachrichten in ${r.cleared} Channels gelöscht`,
      r.more.length ? `⏳ Noch alte Nachrichten übrig in: ${r.more.slice(0, 15).join(", ")} – einfach nochmal ausführen.` : "",
      r.failed.length ? `⚠️ Nicht geklappt:\n${r.failed.slice(0, 15).join("\n")}` : "",
    ].filter(Boolean).join("\n").slice(0, 1900)).catch(() => {})).catch(error => { console.error("Aufräumen fehlgeschlagen:", error); user.send(`❌ Aufräumen abgebrochen: ${error.message}`).catch(() => {}); });
    return null;
  }
  return i.reply({ content: "Unbekannte Aktion.", flags: MessageFlags.Ephemeral });
}

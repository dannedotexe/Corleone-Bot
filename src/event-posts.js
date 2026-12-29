import { CONTROL_SQL, isControlEvent } from "./control-detect.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, EmbedBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder } from "discord.js";
import { colorNumber, defaultsFor, panelTexts } from "./services/texts.js";
import { describeSchedule } from "./services/event-series.js";
import { numberedMentions } from "./presentation.js";

/*
 * Alle Discord-Posts eines Events an einer Stelle:
 * - Event-Karte mit Teilnehmen/Abmelden im Anmelde-Channel (CHANNEL_EVENT_SIGNUP, sonst Ankündigungs-Channel)
 * - kurze Ankündigung mit Link zur Karte im Ankündigungs-Channel, falls beide Channels verschieden sind
 * - Erinnerungen als Antwort auf die Karte, nur an die Angemeldeten
 * Texte sind über die Website anpassbar (Panel-Texte → Events).
 */
const unix = iso => Math.floor(new Date(iso).getTime() / 1000);
const STATE = { running: { prefix: "🔴 Läuft · ", color: 0xe67e22 }, ended: { prefix: "🏁 Beendet · ", color: 0x7f8c8d }, cancelled: { prefix: "❌ Abgesagt · ", color: 0xe74c3c } };

/** Platzhalter in Texten: {name} {zeit} {uhrzeit} {relativ} {treffpunkt} {anmeldung}. */
export function fillTemplate(template, event, { link = "", reference = new Date() } = {}) {
  const t = unix(event.starts_at);
  // {minuten}: feste Zahl zum Sendezeitpunkt – anders als {relativ} rechnet Discord sie später nicht um.
  const minutes = Math.max(0, Math.round((new Date(event.starts_at).getTime() - reference.getTime()) / 60_000));
  return String(template ?? "").replaceAll("{minuten}", String(minutes))
    .replaceAll("{name}", event.name).replaceAll("{zeit}", `<t:${t}:F>`).replaceAll("{uhrzeit}", `<t:${t}:t>`)
    .replaceAll("{relativ}", `<t:${t}:R>`).replaceAll("{treffpunkt}", event.location || "—").replaceAll("{anmeldung}", link || "");
}

const participantsOf = (db, eventId) => db.prepare("SELECT user_id FROM event_participants WHERE event_id=? AND status IN ('signed_up','present') ORDER BY updated_at").all(eventId);
const waitlistOf = (db, eventId) => db.prepare("SELECT user_id FROM event_waitlist WHERE event_id=? ORDER BY COALESCE(priority,0) DESC,created_at,user_id").all(eventId).map(r => r.user_id);
/** Andere offene Events, die (fast) gleichzeitig beginnen. */
export const overlapsOf = (db, event, minutes) => !minutes ? [] : db.prepare("SELECT id,name,starts_at,channel_id,message_id,guild_id FROM events WHERE guild_id=? AND id<>? AND status='scheduled' AND signup_closed_at IS NULL AND ABS(strftime('%s',starts_at)-strftime('%s',?))<? ORDER BY starts_at")
  .all(event.guild_id, event.id, event.starts_at, minutes * 60);
const seriesOf = (db, event) => (event.series_id ? db.prepare("SELECT * FROM event_series WHERE id=?").get(event.series_id) : null);

/** Kartenstil wie bei Zenin: „v2“ = Discord-Komponenten (Status-Kasten, feste Plätze 01–N), „embed“ = alte Karte. Kovac: v2. */
export const eventCardStyle = () => (process.env.EVENT_CARD_STYLE || "v2").toLowerCase();

export function eventCardPayload(options) {
  return (options.style ?? eventCardStyle()) === "v2" ? eventCardV2(options) : eventCardEmbed(options);
}

const STATUS_V2 = { scheduled: "🟢 **Anmeldung offen**", running: "🔴 **Läuft – Anmeldung geschlossen**", ended: "🏁 **Beendet**", cancelled: "❌ **Abgesagt**" };
/** Karte im Komponenten-Stil: Kopf, Status-Kasten, nummerierte Plätze, Knöpfe in der Karte. */
function eventCardV2({ event, participants = [], texts = defaultsFor("events"), state = event.status, series = null, botId = null, waitlist = [], overlaps = [], exclusive = false }) {
  const look = STATE[state], t = unix(event.starts_at);
  const container = new ContainerBuilder().setAccentColor(look?.color ?? colorNumber(texts.color || "#8a46f0"));
  const text = content => container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content.slice(0, 3800)));
  const line = (large = false) => container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(large ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small));
  text(`${texts.author ? `-# ${texts.author}\n` : ""}## ${look ? look.prefix : "⚔️ "}${event.name}\n-# Runde <t:${t}:f>`);
  if (event.description && !event.description.startsWith("Wiederkehrende Familienaktivität")) text(event.description.slice(0, 1500));
  const max = event.max_participants || 0, count = participants.length;
  const status = [
    STATUS_V2[state] ?? STATUS_V2.scheduled,
    `👥 **${count}${max ? ` / ${max}` : ""}** angemeldet${event.min_participants ? ` · mind. ${event.min_participants}` : ""}`,
    `🕒 Start <t:${t}:t> · <t:${t}:R>`,
    event.location ? `📍 ${event.location.slice(0, 200)}` : "",
    event.host_id && event.host_id !== botId && !event.series_id ? `👤 <@${event.host_id}>` : "",
    event.equipment ? `🧰 ${event.equipment.slice(0, 300)}` : "",
    event.notes && event.notes !== "Automatisch aus dem Aktivitätenplan erstellt." ? `ℹ️ ${event.notes.slice(0, 300)}` : "",
  ].filter(Boolean);
  line(); text(status.map(l => `> ${l}`).join("\n"));
  // Plätze: bei Maximum feste Plätze 01–N (frei = —), sonst die Angemeldeten durchnummeriert.
  const pad = n => String(n).padStart(2, "0");
  const slots = max && max <= 30 ? Array.from({ length: Math.max(max, count) }, (_, i) => `\`${pad(i + 1)}\` ${participants[i] ? `<@${participants[i].user_id}>` : "—"}`)
    : participants.slice(0, 40).map((p, i) => `\`${pad(i + 1)}\` <@${p.user_id}>`);
  if (!max && count > 40) slots.push(`… +${count - 40} weitere`);
  line(); text(`### ${texts.participantsLabel || "Teilnehmer"}\n${slots.join("\n") || texts.emptyParticipants || "—"}`);
  if (waitlist.length && state === "scheduled") text(`### ⏳ Warteliste (${waitlist.length})\n${waitlist.slice(0, 15).map((id, i) => `\`${pad(i + 1)}\` <@${id}>`).join("\n")}`);
  if (overlaps.length && !look) text(`> ⚠️ **Gleichzeitig:** ${overlaps.map(o => `**${o.name}** <t:${unix(o.starts_at)}:t>`).join(", ")}${exclusive ? "\n> Du kannst nur bei einem dabei sein – wer sich hier anmeldet, wird dort automatisch abgemeldet." : ""}`);
  const footer = series ? `${texts.seriesFooter || "Wiederkehrende Aktivität"} · ${describeSchedule(series)}` : texts.footer;
  if (footer) text(`-# ${footer}`);
  if (!look) {
    line(true);
    container.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`event:join:${event.id}`).setLabel(texts.joinButton || "Anmelden").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`event:leave:${event.id}`).setLabel(texts.leaveButton || "Abmelden").setStyle(ButtonStyle.Primary),
      // Nur Event-Team/Leitung kann sie benutzen (Discord zeigt Buttons immer allen).
      new ButtonBuilder().setCustomId(`evm:open:${event.id}`).setLabel("👥 Verwalten").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`att:open:${event.id}`).setLabel("🏁 Event beenden").setStyle(ButtonStyle.Danger),
    ));
  }
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

function eventCardEmbed({ event, participants = [], texts = defaultsFor("events"), state = event.status, series = null, botId = null, waitlist = [], overlaps = [], exclusive = false }) {
  const look = STATE[state];
  const embed = new EmbedBuilder().setColor(look?.color ?? colorNumber(texts.color || "#8a46f0"))
    .setTitle(`${look?.prefix ?? "📅 "}${event.name}`.slice(0, 256)).setTimestamp();
  if (texts.author) embed.setAuthor({ name: texts.author });
  if (event.description && !event.description.startsWith("Wiederkehrende Familienaktivität")) embed.setDescription(event.description.slice(0, 4000));
  const fields = [{ name: "🕒 Beginn", value: `<t:${unix(event.starts_at)}:F>\n<t:${unix(event.starts_at)}:R>`, inline: true }];
  if (event.location) fields.push({ name: "📍 Treffpunkt", value: event.location.slice(0, 1024), inline: true });
  if (event.host_id && event.host_id !== botId && !event.series_id) fields.push({ name: "👤 Veranstalter", value: `<@${event.host_id}>`, inline: true });
  if (event.equipment) fields.push({ name: "🧰 Ausrüstung", value: event.equipment.slice(0, 1024), inline: false });
  if (event.notes && event.notes !== "Automatisch aus dem Aktivitätenplan erstellt.") fields.push({ name: "ℹ️ Hinweise", value: event.notes.slice(0, 1024), inline: false });
  const list = numberedMentions(participants.map(p => p.user_id), { empty: texts.emptyParticipants || "—" });
  fields.push({ name: `🙋 ${texts.participantsLabel || "Teilnehmende"} (${participants.length}${event.max_participants ? `/${event.max_participants}` : ""}${event.min_participants ? ` · mind. ${event.min_participants}` : ""})`, value: list.slice(0, 1024), inline: false });
  if (overlaps.length && !look) fields.push({ name: "⚠️ Gleichzeitig", value: `${overlaps.map(o => `**${o.name}** <t:${unix(o.starts_at)}:t>`).join(", ")}${exclusive ? "\nDu kannst nur bei einem dabei sein – wer sich hier anmeldet, wird dort automatisch abgemeldet." : ""}`.slice(0, 1024), inline: false });
  if (waitlist.length && state === "scheduled") fields.push({ name: `⏳ Warteliste (${waitlist.length})`, value: numberedMentions(waitlist).slice(0, 1024), inline: false });
  embed.addFields(fields);
  const footer = series ? `${texts.seriesFooter || "Wiederkehrende Aktivität"} · ${describeSchedule(series)}` : texts.footer;
  if (footer) embed.setFooter({ text: footer.slice(0, 2048) });
  const components = !look ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`event:join:${event.id}`).setLabel(texts.joinButton || "Teilnehmen").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`event:leave:${event.id}`).setLabel(texts.leaveButton || "Abmelden").setStyle(ButtonStyle.Secondary),
    // Nur Event-Team/Leitung kann ihn benutzen (Discord zeigt Buttons immer allen); öffnet die Anwesenheit.
    new ButtonBuilder().setCustomId(`evm:open:${event.id}`).setLabel("👥 Verwalten").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`att:open:${event.id}`).setLabel("🏁 Event beenden").setStyle(ButtonStyle.Danger),
  )] : [];
  return { embeds: [embed], components };
}

/**
 * Ankündigung als richtige Karte: Event-Name als Titel, Beginn mit Countdown, Treffpunkt, Anmeldestand, Banner und
 * Anmelde-Knopf. Nach Beginn/Ende zeigt sie nur noch den Status. banner: öffentliches Bild (z. B. Familien-Banner).
 */
export function announcementPayload({ event, texts, link, pingRoles = [], state = event.status, signedUp = null, banner = null }) {
  const look = STATE[state];
  const embed = new EmbedBuilder().setColor(look?.color ?? colorNumber(texts.color || "#8a46f0"))
    .setTitle(`${look?.prefix ?? "📢 "}${event.name}`.slice(0, 256));
  if (texts.author) embed.setAuthor({ name: texts.author });
  if (!look) {
    const text = fillTemplate(texts.announceText, event, { link }).trim();
    if (text) embed.setDescription(text.slice(0, 4000));
    const t = unix(event.starts_at);
    const fields = [{ name: "🕒 Beginn", value: `<t:${t}:t> Uhr\n<t:${t}:R>`, inline: true }];
    if (event.location) fields.push({ name: "📍 Treffpunkt", value: event.location.slice(0, 1024), inline: true });
    if (signedUp != null) fields.push({ name: "🙋 Angemeldet", value: `**${signedUp}**${event.max_participants ? ` / ${event.max_participants}` : ""}`, inline: true });
    embed.addFields(fields);
    if (banner) embed.setImage(banner);
    if (texts.footer) embed.setFooter({ text: texts.footer.slice(0, 2048) });
    embed.setTimestamp(new Date(event.starts_at));
  }
  const components = link && !look ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(link).setLabel(texts.announceButton || "Zur Anmeldung"))] : [];
  return { content: !look && pingRoles.length ? pingRoles.map(id => `<@&${id}>`).join(" ") : undefined, embeds: [embed], components, allowedMentions: { roles: look ? [] : pingRoles } };
}

// Familien-Banner von der eigenen Website (nur wenn sie öffentlich per https läuft).
const bannerUrl = config => (/^https:\/\//.test(config.DASHBOARD_PUBLIC_URL ?? "") ? `${config.DASHBOARD_PUBLIC_URL.replace(/\/$/, "")}/assets/kovac-banner.gif?v=2` : null);
const getChannel = (client, id) => (id && client.channels?.fetch ? client.channels.fetch(id).catch(() => null) : Promise.resolve(null));
const messageLink = (guildId, channelId, messageId) => `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
async function fetchMessage(client, channelId, messageId) {
  if (!channelId || !messageId) return null;
  const channel = await getChannel(client, channelId);
  return channel ? channel.messages.fetch(messageId).catch(() => null) : null;
}

/**
 * Veröffentlicht Karte (+ Ankündigung). Gibt die IDs zurück; der Aufrufer speichert sie.
 * Wirft, wenn die Karte nicht gesendet werden kann (dann wird nichts gespeichert).
 */
export async function publishEvent({ db, client, config, event, fallbackChannel = null }) {
  const texts = panelTexts(db, config.DISCORD_GUILD_ID, "events");
  const signupId = config.CHANNEL_EVENT_SIGNUP || config.CHANNEL_EVENT_ANNOUNCEMENTS;
  const signup = (await getChannel(client, signupId)) ?? fallbackChannel;
  if (typeof signup?.send !== "function") throw new Error("Kein erreichbarer Event-Channel eingestellt (Einstellungen → Channels → Event-Anmeldung / Event-Ankündigungen).");
  const pingRoles = config.EVENT_PING_ROLES ?? [];
  const announceSeparately = config.CHANNEL_EVENT_ANNOUNCEMENTS && config.CHANNEL_EVENT_ANNOUNCEMENTS !== signup.id;
  const card = eventCardPayload({ event, texts, series: seriesOf(db, event), botId: client.user?.id, overlaps: overlapsOf(db, event, config.EVENT_OVERLAP_MINUTES), exclusive: Boolean(config.EVENT_OVERLAP_EXCLUSIVE) });
  if (!announceSeparately && pingRoles.length) {
    const pings = pingRoles.map(id => `<@&${id}>`).join(" ");
    // Komponenten-Karten haben keinen „content“: Ping als eigene Textzeile über der Karte.
    if (card.flags === MessageFlags.IsComponentsV2) card.components.unshift(new TextDisplayBuilder().setContent(pings));
    else card.content = pings;
    card.allowedMentions = { roles: pingRoles };
  }
  const message = await signup.send(card);
  let announcement = null;
  if (announceSeparately) {
    const channel = await getChannel(client, config.CHANNEL_EVENT_ANNOUNCEMENTS);
    const link = messageLink(signup.guildId ?? config.DISCORD_GUILD_ID, signup.id, message.id);
    announcement = channel ? await channel.send(announcementPayload({ event, texts, link, pingRoles, signedUp: participantsOf(db, event.id).length, banner: bannerUrl(config) })).catch(error => { console.warn("Event-Ankündigung fehlgeschlagen:", error.message); return null; }) : null;
  }
  return { channelId: signup.id, messageId: message.id, announceChannelId: announcement?.channelId ?? null, announceMessageId: announcement?.id ?? null, message, announcement };
}

/** Speichert die Post-IDs eines Events. */
export function storeEventPosts(db, eventId, posted) {
  db.prepare("UPDATE events SET channel_id=?,message_id=?,announce_channel_id=?,announce_message_id=? WHERE id=?").run(posted.channelId, posted.messageId, posted.announceChannelId, posted.announceMessageId, eventId);
}

export async function deleteEventPosts({ client, posted }) {
  await posted.message?.delete().catch(() => {});
  await posted.announcement?.delete().catch(() => {});
}

/**
 * Aktualisiert Karte und Ankündigung nach Änderungen, Anmeldungen oder Statuswechsel. Bei beendeten automatischen
 * Aktivitäten werden die Posts auf Wunsch gelöscht (EVENT_SERIES_DELETE_ENDED); Daten bleiben in der Datenbank.
 */
export async function refreshEventPosts({ db, client, config, event, state = event.status, cardOnly = false }) {
  // Nach Beginn ist die Anmeldung zu: Karte zeigt „Läuft“ ohne Anmelde-Buttons.
  if (state === "scheduled" && event.signup_closed_at) state = "running";
  const texts = panelTexts(db, config.DISCORD_GUILD_ID, "events");
  const card = await fetchMessage(client, event.channel_id, event.message_id);
  const announcement = cardOnly ? null : await fetchMessage(client, event.announce_channel_id, event.announce_message_id);
  // Automatische Aktivitäten und Staatliche Kontrollen: nach dem Ende Posts löschen (Daten bleiben gespeichert).
  if ((event.series_id || isControlEvent(event)) && state !== "scheduled" && config.EVENT_SERIES_DELETE_ENDED) {
    await card?.delete?.()?.catch?.(() => {}); await announcement?.delete?.()?.catch?.(() => {});
    return Boolean(card);
  }
  let current = card;
  const payload = eventCardPayload({ event, participants: participantsOf(db, event.id), texts, state, series: seriesOf(db, event), botId: client.user?.id, waitlist: waitlistOf(db, event.id), overlaps: overlapsOf(db, event, config.EVENT_OVERLAP_MINUTES), exclusive: Boolean(config.EVENT_OVERLAP_EXCLUSIVE) });
  if (card && payload.flags === MessageFlags.IsComponentsV2) {
    const isV2 = card.flags?.has?.(MessageFlags.IsComponentsV2);
    if (isV2) await card.edit({ ...payload, allowedMentions: { parse: [] } }).catch(() => {});
    else {
      // Alte Embed-Karte: lässt sich nicht in den neuen Stil umbauen. Offene Events neu posten und die alte löschen,
      // sonst (oder wenn das Posten scheitert) die alte Karte im alten Stil aktualisieren, damit sie „Beendet“ usw. zeigt.
      const fresh = state === "scheduled" && typeof card.channel?.send === "function" ? await card.channel.send(payload).catch(() => null) : null;
      if (fresh) {
        db.prepare("UPDATE events SET channel_id=?,message_id=? WHERE id=?").run(fresh.channelId ?? card.channelId, fresh.id, event.id);
        await card.delete().catch(() => {});
        current = fresh;
      } else await card.edit({ ...eventCardPayload({ event, participants: participantsOf(db, event.id), texts, state, series: seriesOf(db, event), botId: client.user?.id, waitlist: waitlistOf(db, event.id), overlaps: overlapsOf(db, event, config.EVENT_OVERLAP_MINUTES), exclusive: Boolean(config.EVENT_OVERLAP_EXCLUSIVE), style: "embed" }), content: state === "scheduled" ? card.content || null : null, allowedMentions: { parse: [] } }).catch(() => {});
    }
  } else if (card) await card.edit({ ...payload, content: state === "scheduled" ? card.content || null : null, allowedMentions: { parse: [] } }).catch(() => {});
  if (announcement) {
    const link = current ? messageLink(current.guildId ?? config.DISCORD_GUILD_ID, current.channelId ?? card.channelId, current.id) : "";
    await announcement.edit({ ...announcementPayload({ event, texts, link, state, signedUp: participantsOf(db, event.id).length, banner: bannerUrl(config) }), content: state === "scheduled" ? announcement.content || null : null, allowedMentions: { parse: [] } }).catch(() => {});
  }
  return Boolean(card);
}

/** Erinnerung als Antwort auf die Event-Karte; erwähnt nur Angemeldete. */
/**
 * Event hat begonnen: Anmeldung schließen. Aktivitäten und Staatliche Kontrollen verlieren ihre Karte (die Anwesenheit
 * läuft über den Event-Check), manuelle Events zeigen „Läuft“. So steht im Anmelde-Channel immer nur das nächste Event.
 */
export async function closeStartedSignups({ db, client, config, reference = new Date() }) {
  // Staatliche Kontrollen starten oft „jetzt“ – dort bleibt die Anmeldung bis zum Ende offen.
  const rows = db.prepare(`SELECT * FROM events WHERE guild_id=? AND status='scheduled' AND signup_closed_at IS NULL AND starts_at<=? AND NOT ${CONTROL_SQL} LIMIT 25`).all(config.DISCORD_GUILD_ID, reference.toISOString());
  for (const row of rows) {
    if (!db.prepare("UPDATE events SET signup_closed_at=? WHERE id=? AND signup_closed_at IS NULL").run(reference.toISOString(), row.id).changes) continue;
    await refreshEventPosts({ db, client, config, event: { ...row, signup_closed_at: reference.toISOString() }, state: "running" }).catch(() => {});
  }
  return rows.length;
}

export async function sendEventReminder({ db, client, config, event }) {
  const texts = panelTexts(db, config.DISCORD_GUILD_ID, "events");
  const all = participantsOf(db, event.id).slice(0, 50).map(p => p.user_id);
  // Ohne Anmeldungen gibt es niemanden zu erinnern – keine leeren Erinnerungen im Channel.
  if (!all.length) return false;
  const card = await fetchMessage(client, event.channel_id, event.message_id);
  const embed = new EmbedBuilder().setColor(colorNumber(texts.color || "#8a46f0"))
    .setDescription(`${fillTemplate(texts.reminderText, event)}${event.location ? `\n📍 ${event.location}` : ""}${event.equipment ? `\n🧰 ${event.equipment}` : ""}`.slice(0, 4000));
  // Im Channel wird die Familienrolle markiert statt jede angemeldete Person einzeln (Event-Ping-Rolle, sonst Familienrolle).
  const roles = (config.EVENT_PING_ROLES?.length ? config.EVENT_PING_ROLES : config.ROLE_MEMBERS ?? []).slice(0, 5);
  const payload = roles.length
    ? { content: roles.map(id => `<@&${id}>`).join(" "), embeds: [embed], allowedMentions: { roles, repliedUser: false } }
    : { content: all.map(id => `<@${id}>`).join(" "), embeds: [embed], allowedMentions: { users: all, repliedUser: false } };
  // Nur die neueste Erinnerung bleibt stehen; die vorige wird gelöscht (hält den Event-Channel sauber).
  await deleteReminder({ db, client, event });
  const channel = card ? null : await getChannel(client, event.channel_id);
  const sent = card ? await card.reply(payload).catch(error => { console.warn(`Event-Erinnerung ${event.id} fehlgeschlagen:`, error.message); return null; })
    : channel ? await channel.send(payload).catch(() => null) : null;
  if (sent?.id) db.prepare("UPDATE events SET reminder_channel_id=?,reminder_message_id=? WHERE id=?").run(sent.channelId ?? sent.channel?.id ?? event.channel_id, sent.id, event.id);
  return Boolean(sent);
}

/** Löscht die zuletzt gesendete Erinnerung eines Events (falls vorhanden). */
export async function deleteReminder({ db, client, event }) {
  const row = db.prepare("SELECT reminder_channel_id,reminder_message_id FROM events WHERE id=?").get(event.id);
  if (!row?.reminder_message_id) return false;
  db.prepare("UPDATE events SET reminder_channel_id=NULL,reminder_message_id=NULL WHERE id=?").run(event.id);
  const message = await fetchMessage(client, row.reminder_channel_id, row.reminder_message_id);
  return Boolean(await message?.delete?.().then(() => true).catch(() => false));
}

/** Erinnerungen von Events, die begonnen haben, abgesagt oder beendet sind, verschwinden aus dem Channel. */
export async function cleanupReminders({ db, client, reference = new Date() }) {
  const rows = db.prepare("SELECT id FROM events WHERE reminder_message_id IS NOT NULL AND (starts_at<=? OR status<>'scheduled') LIMIT 25").all(reference.toISOString());
  for (const row of rows) await deleteReminder({ db, client, event: row });
  return rows.length;
}

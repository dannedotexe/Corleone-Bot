import test from "node:test";
import assert from "node:assert/strict";
import { ChannelType, SnowflakeUtil } from "discord.js";
import { baseName, planCleanup, planText, tidyName } from "../src/server-cleanup.js";

test("Namen im Kovac-Format: Kategorie „📌 | INFORMATION“, Text „👋┃willkommen“, Sprache „🔊 | Talk 1“", () => {
  assert.equal(baseName("📌・information"), "information");
  assert.equal(tidyName({ name: "📌・information", type: ChannelType.GuildCategory }), "📌 | INFORMATION");
  assert.equal(tidyName({ name: "Events", type: ChannelType.GuildCategory }), "🎉 | EVENTS");
  assert.equal(tidyName({ name: "willkommen", type: ChannelType.GuildText }), "👋┃willkommen");
  assert.equal(tidyName({ name: "🎫・ticket", type: ChannelType.GuildText }), "🎫┃ticket");
  assert.equal(tidyName({ name: "irgendwas", type: ChannelType.GuildText }), "💬┃irgendwas");
  assert.equal(tidyName({ name: "Talk 1", type: ChannelType.GuildVoice }), "🔊 | Talk 1");
  assert.equal(tidyName({ name: "👋┃willkommen", type: ChannelType.GuildText }), null, "passt schon");
});

test("Aufräumen-Plan: löscht nur ungenutzte, nicht zugeordnete Text-Channels und leere Kategorien", async () => {
  const now = Date.now(), old = SnowflakeUtil.generate({ timestamp: now - 90 * 86_400_000 }).toString(), fresh = SnowflakeUtil.generate({ timestamp: now - 86_400_000 }).toString();
  const ch = (id, name, type, parentId = null, lastMessageId = null) => [id, { id, name, type, parentId, lastMessageId, isThread: () => false }];
  const channels = new Map([
    ch("1", "ALT", ChannelType.GuildCategory),
    ch("2", "alter-chat", ChannelType.GuildText, "1", old),
    ch("3", "INFO", ChannelType.GuildCategory),
    ch("4", "regeln", ChannelType.GuildText, "3", old),
    ch("5", "chat", ChannelType.GuildText, "3", fresh),
    ch("60000000000000006", "panel-kanal", ChannelType.GuildText, "3", old),
    ch("70000000000000007", "TICKETS", ChannelType.GuildCategory),
    ch("8", "ticket-tony", ChannelType.GuildText, "70000000000000007", old),
    ch("9", "Talk", ChannelType.GuildVoice, "3"),
  ]);
  const guild = { channels: { fetch: async () => channels } };
  const plan = await planCleanup({ guild, config: { CHANNEL_WELCOME: "60000000000000006", CHANNEL_TICKET_CATEGORY: "70000000000000007" }, days: 30, now });
  assert.deepEqual(plan.remove.map(c => c.id).sort(), ["1", "2"], "alter Chat + dann leere Kategorie");
  assert.deepEqual(plan.clear.map(c => c.id).sort(), ["5", "60000000000000006"], "Regeln und Tickets werden nicht geleert");
  assert.ok(plan.rename.some(r => r.channel.id === "9" && r.to === "🔊 | Talk"));
  assert.match(planText(plan), /ENDGÜLTIG LÖSCHEN \(2\)/);
  const keep = await planCleanup({ guild, config: {}, days: 30, now, clearMessages: false });
  assert.equal(keep.clear.length, 0);
});

test("/clear: löscht Nachrichten von Mitgliedern, Bot-Nachrichten und angepinnte bleiben", async () => {
  const { clearChannel } = await import("../src/server-cleanup.js");
  const now = Date.now();
  const msg = (id, author, extra = {}) => [id, { id, author: { id: author }, pinned: false, system: false, createdTimestamp: now - 60_000, delete: async () => {}, ...extra }];
  const all = new Map([msg("5", "u1"), msg("4", "bot"), msg("3", "u2", { pinned: true }), msg("2", "u3"), msg("1", "u1")]);
  const bulk = [];
  const page = new Map(all); page.last = () => [...all.values()].at(-1);
  let calls = 0;
  const channel = { messages: { fetch: async () => (calls++ ? Object.assign(new Map(), { last: () => null }) : page) }, bulkDelete: async ids => { bulk.push(...ids); return new Map(ids.map(id => [id, 1])); } };
  const r = await clearChannel(channel, "bot");
  assert.deepEqual(bulk.sort(), ["1", "2", "5"]);
  assert.equal(r.deleted, 3);
});

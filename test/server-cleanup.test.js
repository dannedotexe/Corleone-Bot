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

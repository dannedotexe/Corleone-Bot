import test from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./helpers.js";
import { getSetting, setSetting } from "../src/database.js";
import { dropRequestOnLeave, handleRankRequestInteraction, rankRequestPanel, requestCard } from "../src/rank-requests.js";
import { buildRankRoster, rosterRanks } from "../src/rank-roster.js";

const LIMITS = ["6=3", "7=5", "8=6", "9=9", "10=10"];
const config = { RANK_ASSIGN_LIMITS: LIMITS };
const setup = () => {
  const names = { r10: "| 10 - Familienoberhaupt", r9: "| 9 - Vize-Leader", r8: "| 8 - Management", r6: "| 6 - Turfer", r3: "| 3 - Kennbar", r1: "| 1 - Rekrut", fam: "Familie" };
  const pos = { r10: 10, r9: 9, r8: 8, r6: 6, r3: 3, r1: 1, fam: 0 };
  const roles = new Map(Object.entries(names).map(([id, name]) => [id, { id, name, position: pos[id] }]));
  const mk = (id, ids) => {
    const cache = new Map(ids.map(x => [x, roles.get(x)]));
    return { id, displayName: id, user: { tag: id }, roles: { cache, add: async r => cache.set(r.id ?? r, roles.get(r.id ?? r)), remove: async r => cache.delete(r.id ?? r) } };
  };
  const members = { boss: mk("boss", ["r8"]), turfer: mk("turfer", ["r6"]), joe: mk("joe", ["r1"]) };
  const guild = { id: "g", ownerId: "x", roles: { fetch: async () => roles }, members: { fetch: async id => members[id] } };
  for (const m of Object.values(members)) m.guild = guild;
  return { guild, members, roles };
};
const interaction = (guild, customId, userId, values) => {
  const out = {};
  return { out, i: { customId, guild, user: { id: userId, tag: userId }, values, isStringSelectMenu: () => Boolean(values), message: { embeds: [{ title: "x" }], delete: async () => {} },
    reply: async r => { out.reply = r.content; }, update: async r => { out.update = r; } } };
};

test("Rang-Anfrage: Panel-Knopf und Auswahl 1–9 (höchster zuerst)", async () => {
  assert.equal(rankRequestPanel().components[0].toJSON().components[0].custom_id, "rankreq:open");
  const { guild } = setup();
  const card = await requestCard({ guild, userId: "joe", config });
  const select = card.components[0].toJSON().components[0];
  assert.equal(select.custom_id, "rankreq:pick:joe");
  assert.deepEqual(select.options.map(o => o.label), ["9 – Vize-Leader", "8 – Management", "6 – Turfer", "3 – Kennbar", "1 – Rekrut"]);
  assert.equal(card.components[1].toJSON().components[0].custom_id, "rankreq:deny:joe");
});

test("Rang-Anfrage: Grenzen wie bei /rang (RANK_ASSIGN_LIMITS), alter Rang fliegt raus", async () => {
  const { guild, members } = setup();
  const db = testDb();
  setSetting(db, "g", "RANKREQ_OPEN_joe", "card1");
  let x = interaction(guild, "rankreq:pick:joe", "joe", ["r3"]);
  await handleRankRequestInteraction({ i: x.i, db, config });
  assert.match(x.out.reply, /nur die Leitung \(ab Rang 6\)/);
  x = interaction(guild, "rankreq:pick:joe", "turfer", ["r6"]);
  await handleRankRequestInteraction({ i: x.i, db, config });
  assert.match(x.out.reply, /nur bis Rang 3/);
  assert.ok(members.joe.roles.cache.has("r1"));
  x = interaction(guild, "rankreq:pick:joe", "boss", ["r6"]);
  await handleRankRequestInteraction({ i: x.i, db, config });
  assert.ok(members.joe.roles.cache.has("r6") && !members.joe.roles.cache.has("r1"));
  assert.equal(x.out.update.components.length, 0);
  assert.equal(getSetting(db, "g", "RANKREQ_OPEN_joe"), "");
  const row = db.prepare("SELECT details FROM audit_logs WHERE action='rank_request.granted'").get();
  assert.equal(JSON.parse(row.details).rank, 6);
});

test("Rang-Anfrage: Ablehnen schließt die Karte, nur für die Leitung", async () => {
  const { guild } = setup();
  const db = testDb();
  let x = interaction(guild, "rankreq:deny:joe", "joe");
  await handleRankRequestInteraction({ i: x.i, db, config });
  assert.match(x.out.reply, /nur die Leitung/);
  x = interaction(guild, "rankreq:deny:joe", "turfer");
  await handleRankRequestInteraction({ i: x.i, db, config });
  assert.equal(x.out.update.components.length, 0);
  assert.match(x.out.update.embeds[0].toJSON().description, /abgelehnt/);
});

test("Rang-Anfrage: nur Verifizierte dürfen anfragen, nur eine offene Anfrage", async () => {
  const { guild, members } = setup();
  const db = testDb();
  const sent = [];
  const channel = { send: async p => { sent.push(p); return { id: `m${sent.length}` }; }, messages: { fetch: async id => (id === "m1" ? { id } : null) } };
  let x = interaction(guild, "rankreq:open", "joe");
  x.i.channel = channel; x.i.member = members.joe;
  await handleRankRequestInteraction({ i: x.i, db, config: { ...config, ROLE_VERIFIED: ["ver"] } });
  assert.match(x.out.reply, /verifizieren/);
  assert.equal(sent.length, 0);
  members.joe.roles.cache.set("ver", { id: "ver", name: "Verifiziert" });
  x = interaction(guild, "rankreq:open", "joe");
  x.i.channel = channel; x.i.member = members.joe;
  await handleRankRequestInteraction({ i: x.i, db, config: { ...config, ROLE_VERIFIED: ["ver"] } });
  assert.equal(sent.length, 1);
  assert.equal(getSetting(db, "g", "RANKREQ_OPEN_joe"), "m1");
  x = interaction(guild, "rankreq:open", "joe");
  x.i.channel = channel; x.i.member = members.joe;
  await handleRankRequestInteraction({ i: x.i, db, config: { ...config, ROLE_VERIFIED: ["ver"] } });
  assert.match(x.out.reply, /schon eine offene/);
  assert.equal(sent.length, 1);
});

test("Rang-Anfrage: „Freund“ auswählbar – ersetzt den Rang", async () => {
  const { guild, members, roles } = setup();
  roles.set("fr", { id: "fr", name: "| Freund", position: 2 });
  const card = await requestCard({ guild, userId: "joe", config });
  const opts = card.components[0].toJSON().components[0].options;
  assert.equal(opts.at(-1).value, "fr");
  const x = interaction(guild, "rankreq:pick:joe", "boss", ["fr"]);
  await handleRankRequestInteraction({ i: x.i, db: testDb(), config });
  assert.ok(members.joe.roles.cache.has("fr") && !members.joe.roles.cache.has("r1"));
  assert.equal(x.out.update.components.length, 0);
});

test("Rang-Anfrage: verlässt die Person den Server, verschwindet ihre Karte", async () => {
  const db = testDb();
  let deleted = false;
  const channel = { messages: { fetch: async id => (id === "card1" ? { delete: async () => { deleted = true; } } : null) } };
  const guild = { id: "g", channels: { fetch: async id => (id === "ch" ? channel : null) } };
  setSetting(db, "g", "PANEL_RANK_REQUEST", "ch:panel");
  setSetting(db, "g", "RANKREQ_OPEN_joe", "card1");
  assert.equal(await dropRequestOnLeave({ db, guild, userId: "joe", config: {} }), true);
  assert.ok(deleted);
  assert.equal(getSetting(db, "g", "RANKREQ_OPEN_joe"), "");
  assert.equal(await dropRequestOnLeave({ db, guild, userId: "joe", config: {} }), false);
});

test("Rang-Übersicht: höchster Rang zuerst, ohne Bots, Mindestrang blendet aus", () => {
  const member = (id, bot = false) => [id, { id, displayName: id, user: { bot } }];
  const roles = [
    { id: "a", name: "| 10 - Familienoberhaupt", position: 10, members: new Map([member("boss")]) },
    { id: "b", name: "| 6 - Turfer", position: 6, members: new Map([member("zoe"), member("anna"), member("bot", true)]) },
    { id: "c", name: "| 1 - Rekrut", position: 1, members: new Map() },
    { id: "d", name: "Familie", position: 0, members: new Map([member("anna")]) },
  ];
  const guild = { roles: { cache: new Map(roles.map(r => [r.id, r])) } };
  const ranks = rosterRanks(guild);
  assert.deepEqual(ranks.map(r => r.roleId), ["a", "b", "c"]);
  const payload = buildRankRoster(guild, ranks, 0);
  const text = payload.embeds[0].toJSON().description;
  assert.ok(text.indexOf("Familienoberhaupt") < text.indexOf("Turfer"));
  assert.match(text, /\*\*Turfer\*\*\n<@anna>\n<@zoe>/);
  assert.doesNotMatch(text, /<@bot>/);
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  const top = buildRankRoster(guild, ranks, 6).embeds[0].toJSON().description;
  assert.match(top, /Turfer/);
  assert.doesNotMatch(top, /Rekrut/);
  // Eingestellte Ränge (RANK_ROLES_JSON) haben Vorrang vor der Namens-Erkennung.
  assert.deepEqual(rosterRanks(guild, [{ label: "10 Boss", roleId: "a" }, { label: "x", roleId: "fehlt" }]), [{ roleId: "a", label: "10 Boss" }]);
});

test("Rang-Übersicht: Standard zeigt nur Ränge ab 7 (bis Turf-Leader), einstellbar", async () => {
  const { loadConfig } = await import("../src/config.js");
  const config = loadConfig({ DISCORD_TOKEN: "test-only", DISCORD_CLIENT_ID: "12345678901234567", DISCORD_GUILD_ID: "10000000000000001" });
  assert.equal(config.RANK_ROSTER_MIN_RANK, 7);
  const { SETTING_KEYS } = await import("../src/services/settings.js");
  assert.ok(SETTING_KEYS.has("RANK_ROSTER_MIN_RANK"), "auf der Website änderbar");
});

import test from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./helpers.js";
import { createBlacklistService } from "../src/services/blacklist.js";
import { checkJoin, checkVerified, blacklistPayload } from "../src/blacklist.js";
import { createTaskService } from "../src/services/tasks.js";

const G = "10000000000000001", BAD = "30000000000000666", OK = "30000000000000001";
function member(id, sink) {
  return { id, displayName: id, user: { tag: id }, guild: { id: G, ownerId: "1", name: "Corleone", members: { ban: async (uid, o) => sink.push(["ban", uid, o.reason]), fetch: async () => member(id, sink) } }, send: async () => {}, kick: async r => sink.push(["kick", id, r]) };
}

test("Blacklist: nur über IDs, Pflichtangaben geprüft, doppelt abgelehnt", () => {
  const db = testDb(), bl = createBlacklistService(db);
  assert.throws(() => bl.add({ guildId: G, name: "Nur Name", reason: "Betrug", actorId: "u" }), /Discord-ID oder Ingame-ID/);
  assert.throws(() => bl.add({ guildId: G, userId: "123", reason: "Betrug", actorId: "u" }), /17–20/);
  bl.add({ guildId: G, userId: BAD, name: "Fake", reason: "Betrug", actorId: "u" });
  assert.throws(() => bl.add({ guildId: G, userId: BAD, reason: "nochmal", actorId: "u" }), /schon/);
  assert.equal(bl.match({ guildId: G, userId: OK }), null, "gleicher Name zählt nicht – nur IDs");
  assert.ok(blacklistPayload(bl.active(G)).embeds[0].data.description.includes("Fake"));
});

test("Blacklist: Beitritt per Discord-ID → Bann, Verifizierung per Ingame-ID → Kick, Invite wird abgelehnt", async () => {
  const db = testDb(), bl = createBlacklistService(db), sink = [], client = { user: { id: "bot" } };
  bl.add({ guildId: G, userId: BAD, reason: "Betrug", action: "ban", actorId: "u" });
  bl.add({ guildId: G, ingameId: "4711", reason: "Spitzel", action: "kick", actorId: "u" });
  assert.equal((await checkJoin({ db, client, member: member(BAD, sink) })).status, "ban");
  assert.equal(await checkJoin({ db, client, member: member(OK, sink) }), null);
  const guild = { id: G, members: { fetch: async id => member(id, sink) } };
  assert.equal((await checkVerified({ db, client, guild, userId: OK, ingameId: "4711" })).status, "kick");
  assert.deepEqual(sink.map(s => s[0]), ["ban", "kick"]);
  const tasks = createTaskService(db), type = tasks.listTypes(G).find(t => t.invite_min_days != null);
  assert.throws(() => tasks.submit({ guildId: G, userId: OK, typeId: type.id, inviteeId: BAD }), /Blacklist/);
});

test("#blacklist-check: ID reinschreiben → ✅ oder ⛔, andere Nachrichten werden ignoriert", async () => {
  const { handleBlacklistCheck } = await import("../src/blacklist.js");
  const db = testDb(), config = { CHANNEL_BLACKLIST: "c1" }, replies = [];
  createBlacklistService(db).add({ guildId: G, ingameId: "4711", reason: "Betrug", actorId: "u" });
  const msg = (content, channelId = "c1") => ({ guildId: G, channelId, content, reply: async p => { replies.push(p.content); return { delete: async () => {} }; }, delete: async () => {} });
  assert.equal(await handleBlacklistCheck({ db, config, message: msg("4711"), keepMs: 0 }), "blacklisted");
  assert.equal(await handleBlacklistCheck({ db, config, message: msg("1234"), keepMs: 0 }), "clear");
  assert.equal(await handleBlacklistCheck({ db, config, message: msg("hallo"), keepMs: 0 }), null);
  assert.equal(await handleBlacklistCheck({ db, config, message: msg("4711", "other"), keepMs: 0 }), null);
  assert.match(replies[0], /⛔.*nicht einladen/); assert.match(replies[1], /✅/);
});

test("Blacklist-Panel: Knöpfe; Prüfen für alle, Sperren nur Leitung", async () => {
  const { handleBlacklistInteraction, blacklistPayload } = await import("../src/blacklist.js");
  assert.deepEqual(blacklistPayload([]).components[0].components.map(b => b.data.custom_id), ["bl:check", "bl:add", "bl:remove"]);
  const db = testDb(), config = { ROLE_LEADERS: ["lead"], BOT_OWNER_IDS: [] }, out = [];
  createBlacklistService(db).add({ guildId: G, ingameId: "4711", reason: "Betrug", actorId: "u" });
  const base = (customId, extra = {}) => ({ customId, guildId: G, user: { id: "x" }, member: { roles: { cache: new Map() } }, isButton: () => false, isModalSubmit: () => false,
    reply: async p => out.push(p.content), editReply: async p => out.push(p.content), deferReply: async function () { this.deferred = true; }, showModal: async m => out.push(`modal:${m.data.custom_id}`), ...extra });
  await handleBlacklistInteraction({ i: base("bl:add", { isButton: () => true }), db, client: {}, config });
  assert.match(out.pop(), /nur die Leitung/);
  await handleBlacklistInteraction({ i: base("bl:check", { isButton: () => true }), db, client: {}, config });
  assert.equal(out.pop(), "modal:bl:m:check");
  await handleBlacklistInteraction({ i: base("bl:m:check", { isModalSubmit: () => true, fields: { getTextInputValue: () => "4711" } }), db, client: {}, config });
  assert.match(out.pop(), /⛔.*nicht einladen/);
});

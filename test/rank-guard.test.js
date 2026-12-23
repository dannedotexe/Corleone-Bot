import test from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./helpers.js";
import { guardRankChanges } from "../src/rank-guard.js";

const config = { RANK_ASSIGN_LIMITS: ["6=3", "7=5", "8=6", "9=9", "10=10"], BOT_OWNER_IDS: [] };
const role = n => ({ id: `r${n}`, name: `| ${n} - Rang${n}` });
function scene({ actorRanks, oldRanks, newRanks, actorId = "actor" }) {
  const dms = [], ops = [];
  const cache = ranks => new Map(ranks.map(n => [`r${n}`, role(n)]));
  const changed = [...newRanks.filter(n => !oldRanks.includes(n)), ...oldRanks.filter(n => !newRanks.includes(n))].map(n => ({ id: `r${n}` }));
  const actor = { id: actorId, roles: { cache: cache(actorRanks) }, permissions: { has: () => false }, send: async t => dms.push(t) };
  const guild = { id: "g", ownerId: "owner", members: { fetch: async () => actor },
    fetchAuditLogs: async () => ({ entries: [{ target: { id: "t" }, createdTimestamp: Date.now(), executor: { id: actorId }, changes: [{ key: "$add", new: changed }] }] }) };
  const member = { id: "t", displayName: "Tony", user: {}, guild, roles: { cache: cache(newRanks), add: async r => ops.push(["add", r.id]), remove: async r => ops.push(["remove", r.id]) } };
  return { args: { db: testDb(), client: { user: { id: "bot" } }, config, oldMember: { roles: { cache: cache(oldRanks) } }, member, wait: 0 }, dms, ops };
}

test("Rang-Grenze im Discord-Menü: erlaubt bis zur Grenze, darüber wird zurückgenommen", async () => {
  const ok = scene({ actorRanks: [6], oldRanks: [2], newRanks: [3] });
  assert.equal((await guardRankChanges(ok.args)).allowed, true);
  assert.deepEqual(ok.ops, []);
  const tooHigh = scene({ actorRanks: [6], oldRanks: [2], newRanks: [2, 5] });
  const r = await guardRankChanges(tooHigh.args);
  assert.equal(r.allowed, false);
  assert.deepEqual(tooHigh.ops, [["remove", "r5"]]);
  assert.match(tooHigh.dms[0], /nur bis Rang 3/);
  const demote = scene({ actorRanks: [7], oldRanks: [6], newRanks: [] });
  assert.equal((await guardRankChanges(demote.args)).allowed, false);
  assert.deepEqual(demote.ops, [["add", "r6"]], "Rang 6 von jemandem wegnehmen darf erst Rang 8");
});

test("Nur ein Rang pro Person: neuer Rang über das Menü entfernt den alten", async () => {
  const promote = scene({ actorRanks: [7], oldRanks: [2], newRanks: [2, 4] });
  const r = await guardRankChanges(promote.args);
  assert.equal(r.allowed, true);
  assert.deepEqual(r.dropped, [2]);
  assert.deepEqual(promote.ops, [["remove", "r2"]]);
  const owner = scene({ actorRanks: [], oldRanks: [5], newRanks: [5, 10], actorId: "owner" });
  assert.equal(await guardRankChanges(owner.args), null);
  assert.deepEqual(owner.ops, [["remove", "r5"]], "auch beim Server-Inhaber");
});

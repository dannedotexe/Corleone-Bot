import test from "node:test";
import assert from "node:assert/strict";
import { assignLimit, assignRank, parseLimits } from "../src/rank-assign.js";

const limits = parseLimits(["6=3", "7=5", "8=6", "9=9", "10=10"]);
test("Rang-Grenzen: 6→3, 7→5, 8→6, 9→9, 10→10, darunter nichts", () => {
  assert.deepEqual([1, 5, 6, 7, 8, 9, 10].map(r => assignLimit(r, limits)), [0, 0, 3, 5, 6, 9, 10]);
});

function setup() {
  const G = "1", roles = new Map([[G, { id: G, name: "@everyone" }]]);
  for (let n = 1; n <= 10; n++) roles.set(`r${n}`, { id: `r${n}`, name: `| ${n} - Rang${n}`, managed: false });
  const member = (id, rankIds) => {
    const cache = new Map(rankIds.map(r => [r, roles.get(r)]));
    return { id, displayName: id, user: { tag: id }, roles: { cache, add: async r => cache.set(r.id, r), remove: async r => cache.delete(r.id) } };
  };
  return { guild: { id: G, roles: { fetch: async () => roles } }, member };
}

test("/rang: Rang 6 befördert bis 3, nicht höher, nicht Höhere, nicht sich selbst", async () => {
  const { guild, member } = setup(), config = { RANK_ASSIGN_LIMITS: ["6=3", "7=5", "8=6", "9=9", "10=10"] };
  const six = member("six", ["r6"]), newbie = member("neu", ["r2"]), boss = member("boss", ["r5"]);
  const r = await assignRank({ guild, actor: six, target: newbie, rank: 3, config });
  assert.deepEqual([r.from, r.to], [2, 3]);
  assert.deepEqual([...newbie.roles.cache.keys()], ["r3"], "alter Rang entfernt");
  await assert.rejects(assignRank({ guild, actor: six, target: newbie, rank: 4, config }), /nur bis Rang 3/);
  await assert.rejects(assignRank({ guild, actor: six, target: boss, rank: 1, config }), /Rang 5/);
  await assert.rejects(assignRank({ guild, actor: six, target: six, rank: 1, config }), /eigenen/);
  await assert.rejects(assignRank({ guild, actor: member("vier", ["r4"]), target: newbie, rank: 1, config }), /höhere Ränge/);
  const nine = member("nine", ["r9"]);
  assert.equal((await assignRank({ guild, actor: nine, target: boss, rank: 9, config })).to, 9);
  assert.equal((await assignRank({ guild, actor: nine, target: newbie, rank: 0, config })).to, 0);
  assert.deepEqual([...newbie.roles.cache.keys()], []);
});

import test from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./helpers.js";
import { createFinance } from "../src/services/finance.js";
import { createAccountClosureService } from "../src/services/account-closures.js";

const ctx = () => {
  const db = testDb(), finance = createFinance(db);
  const x = { db, finance, closures: createAccountClosureService(db, finance), g: "guild", user: "member", staff: "staff" };
  finance.openAccount({ guildId: x.g, userId: x.user, actorId: "bot", note: "Test" });
  return x;
};

test("Löschanfrage entsteht nur einmal und nur mit Konto", () => {
  const x = ctx();
  assert.ok(x.closures.request({ guildId: x.g, userId: x.user, reason: "role_removed" }));
  assert.equal(x.closures.request({ guildId: x.g, userId: x.user, reason: "left" }), null);
  assert.equal(x.closures.request({ guildId: x.g, userId: "ohne-konto", reason: "left" }), null);
  assert.equal(x.closures.pending(x.g).length, 1);
});

test("Bestätigen löscht das Konto, bucht Restguthaben aus und hebt offene Sanktionen auf", () => {
  const x = ctx();
  x.finance.credit({ guildId: x.g, userId: x.user, actorId: x.staff, cents: 5000, reason: "Event", key: "c1" });
  const sanctionId = x.finance.sanction({ guildId: x.g, userId: x.user, actorId: x.staff, cents: 2000, reason: "Verstoß" });
  const req = x.closures.request({ guildId: x.g, userId: x.user, reason: "left" });
  const result = x.closures.confirm({ guildId: x.g, id: req.id, actorId: x.staff });
  assert.deepEqual({ balance: result.balance, voided: result.voidedSanctions }, { balance: 5000, voided: 1 });
  assert.equal(x.db.prepare("SELECT COUNT(*) n FROM accounts WHERE user_id=?").get(x.user).n, 0);
  assert.equal(x.db.prepare("SELECT status FROM sanctions WHERE id=?").get(typeof sanctionId === "string" ? sanctionId : sanctionId.id).status, "void");
  assert.equal(x.db.prepare("SELECT COUNT(*) n FROM transactions WHERE type='correction_debit' AND user_id=?").get(x.user).n, 1);
  assert.equal(x.closures.get(x.g, req.id).status, "confirmed");
  assert.throws(() => x.closures.confirm({ guildId: x.g, id: req.id, actorId: x.staff }), /bereits bearbeitet/);
});

test("Konto behalten schließt die Anfrage ohne Änderung; ohne sicheren Rollenstand wird nicht erneut gefragt", () => {
  const x = ctx();
  const req = x.closures.request({ guildId: x.g, userId: x.user, reason: "role_removed" });
  x.closures.dismiss({ guildId: x.g, id: req.id, actorId: x.staff });
  assert.equal(x.db.prepare("SELECT COUNT(*) n FROM accounts WHERE user_id=?").get(x.user).n, 1);
  assert.equal(x.closures.request({ guildId: x.g, userId: x.user, reason: "role_removed", definite: false }), null);
  assert.ok(x.closures.request({ guildId: x.g, userId: x.user, reason: "left" }));
});

test("Rolle zurückerhalten schließt offene Anfragen automatisch", () => {
  const x = ctx();
  x.closures.request({ guildId: x.g, userId: x.user, reason: "role_removed" });
  assert.equal(x.closures.resolveRejoined({ guildId: x.g, userId: x.user }), 1);
  assert.equal(x.closures.pending(x.g).length, 0);
  assert.ok(x.closures.request({ guildId: x.g, userId: x.user, reason: "role_removed", definite: false }));
});

test("Abgleich beim Start: Ausgetretene und Leute ohne Familienrolle bekommen eine Löschanfrage, nur einmal", async () => {
  const { createAccountClosureService } = await import("../src/services/account-closures.js");
  const { createFinance } = await import("../src/services/finance.js");
  const { testDb } = await import("./helpers.js");
  const db = testDb(), G = "10000000000000001", FAM = "20000000000000001", finance = createFinance(db);
  for (const userId of ["30000000000000001", "30000000000000002", "30000000000000003"]) finance.openAccount({ guildId: G, userId, actorId: "a" });
  const member = roles => ({ roles: { cache: new Set(roles) } });
  const members = new Map([["30000000000000001", member([FAM])], ["30000000000000002", member([])]]);
  const closures = createAccountClosureService(db, finance);
  assert.equal(closures.sweepStale({ guildId: G, members, familyRoleIds: [FAM] }), 2);
  assert.deepEqual(closures.pending(G).map(r => [r.user_id, r.reason]).sort(), [["30000000000000002", "role_removed"], ["30000000000000003", "left"]]);
  for (const row of closures.pending(G)) closures.dismiss({ guildId: G, id: row.id, actorId: "a" });
  assert.equal(closures.sweepStale({ guildId: G, members, familyRoleIds: [FAM] }), 0, "nach „Konto behalten“ nicht erneut fragen");
});

test("Familienmitglieder ohne Konto bekommen eines (z. B. nach dem Zurücksetzen), andere nicht", async () => {
  const { openFamilyAccounts } = await import("../src/services/account-closures.js");
  const db = testDb(), finance = createFinance(db), FAM = "20000000000000001";
  const m = (id, roles, bot = false) => [id, { id, user: { bot }, roles: { cache: new Set(roles) } }];
  const guild = { id: "10000000000000001", members: { fetch: async () => new Map([m("30000000000000001", [FAM]), m("30000000000000002", []), m("30000000000000003", [FAM], true)]) } };
  const config = { ROLE_MEMBERS: [FAM], ACCOUNT_AUTO_OPEN_FOR_MEMBERS: true };
  assert.equal(await openFamilyAccounts({ finance, guild, config }), 1);
  assert.equal(await openFamilyAccounts({ finance, guild, config }), 0, "nicht doppelt");
  assert.equal(await openFamilyAccounts({ finance, guild, config: { ...config, ACCOUNT_AUTO_OPEN_FOR_MEMBERS: false } }), 0);
});

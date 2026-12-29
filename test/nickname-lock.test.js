import test from "node:test";
import assert from "node:assert/strict";
import { PermissionsBitField, PermissionFlagsBits } from "discord.js";
import { guardNickname, lockNicknamePermissions } from "../src/nickname-lock.js";

const db = rows => ({ prepare: () => ({ get: (g, u) => rows[u] }) });
const member = (id, nickname, extra = {}) => {
  const m = { id, nickname, user: { bot: false }, manageable: true, set: [], ...extra };
  m.setNickname = async name => { m.set.push(name); };
  m.guild = { id: "g", ownerId: "owner", members: { fetch: async () => m } };
  return m;
};

test("Namensschutz: abweichender Name wird auf Verifizierungs-Namen gesetzt", async () => {
  const m = member("u1", "Fake Name");
  assert.equal(await guardNickname({ db: db({ u1: { nickname: "Max Muster | 12" } }), oldMember: { nickname: "Max Muster | 12" }, member: m, wait: 0 }), "Max Muster | 12");
  assert.deepEqual(m.set, ["Max Muster | 12"]);
});

test("Namensschutz: passt schon, nicht verifiziert, Inhaber → nichts tun", async () => {
  const ok = member("u1", "Max Muster | 12");
  assert.equal(await guardNickname({ db: db({ u1: { nickname: "Max Muster | 12" } }), member: ok, wait: 0 }), null);
  const unverified = member("u2", "Irgendwas");
  assert.equal(await guardNickname({ db: db({}), member: unverified, wait: 0 }), null);
  const owner = member("owner", "Chef");
  assert.equal(await guardNickname({ db: db({ owner: { nickname: "X | 1" } }), member: owner, wait: 0 }), null);
  assert.deepEqual([...ok.set, ...unverified.set, ...owner.set], []);
});

test("Rechte: Nickname ändern/verwalten unter dem Bot entziehen, Admins und höhere Rollen bleiben", async () => {
  const role = (name, position, flags) => { const r = { name, position, managed: false, permissions: new PermissionsBitField(flags) }; r.setPermissions = async p => { r.permissions = new PermissionsBitField(p); }; return r; };
  const everyone = role("@everyone", 0, [PermissionFlagsBits.ChangeNickname, PermissionFlagsBits.SendMessages]);
  const mod = role("Mod", 3, [PermissionFlagsBits.ManageNicknames]);
  const admin = role("Admin", 4, [PermissionFlagsBits.Administrator]);
  const top = role("Top", 9, [PermissionFlagsBits.ChangeNickname]);
  const guild = { members: { me: { roles: { highest: { position: 5 } } } }, roles: { fetch: async () => new Map([["1", everyone], ["2", mod], ["3", admin], ["4", top]]) } };
  assert.deepEqual(await lockNicknamePermissions(guild), ["@everyone", "Mod"]);
  assert.equal(everyone.permissions.has(PermissionFlagsBits.ChangeNickname), false);
  assert.equal(everyone.permissions.has(PermissionFlagsBits.SendMessages), true);
  assert.equal(top.permissions.has(PermissionFlagsBits.ChangeNickname), true);
});

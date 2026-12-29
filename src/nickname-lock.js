import { PermissionFlagsBits } from "discord.js";

/**
 * Namen ändern nur über die Verifizierung (Wunsch der Familie): Der Discord-Name muss dem gespeicherten
 * Verifizierungs-Namen entsprechen. Ändert jemand ihn trotzdem (z. B. Admin), setzt der Bot ihn zurück.
 * Kurz warten, weil die Verifizierung den Namen setzt, BEVOR sie ihn speichert.
 */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function verifiedNickname(db, guildId, userId) {
  return db.prepare("SELECT nickname FROM member_verifications WHERE guild_id=? AND user_id=?").get(guildId, userId)?.nickname ?? null;
}

export async function guardNickname({ db, oldMember, member, wait = 5000 }) {
  if (member.user?.bot || member.id === member.guild.ownerId) return null;
  if (oldMember && !oldMember.partial && (oldMember.nickname ?? null) === (member.nickname ?? null)) return null;
  if (wait) await sleep(wait);
  const fresh = await member.guild.members.fetch({ user: member.id, force: true }).catch(() => null);
  const expected = verifiedNickname(db, member.guild.id, member.id);
  if (!fresh || !expected || (fresh.nickname ?? null) === expected || !fresh.manageable) return null;
  await fresh.setNickname(expected, "Name nur über die Verifizierung änderbar");
  return expected;
}

/** Rollen unter dem Bot: „Nickname ändern“ und „Nicknames verwalten“ entziehen (Admins ausgenommen). */
export async function lockNicknamePermissions(guild) {
  const me = guild.members.me ?? await guild.members.fetchMe();
  const flags = [PermissionFlagsBits.ChangeNickname, PermissionFlagsBits.ManageNicknames];
  const changed = [];
  for (const role of (await guild.roles.fetch()).values()) {
    if (role.managed || role.position >= me.roles.highest.position || role.permissions.has(PermissionFlagsBits.Administrator)) continue;
    if (!flags.some(flag => role.permissions.has(flag))) continue;
    await role.setPermissions(role.permissions.remove(flags), "Name nur über die Verifizierung änderbar");
    changed.push(role.name);
  }
  return changed;
}

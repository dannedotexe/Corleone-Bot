import { AuditLogEvent, PermissionFlagsBits } from "discord.js";
import { audit } from "./database.js";
import { assignLimit, parseLimits, rankOfName } from "./rank-assign.js";

/**
 * Ränge über das normale Discord-Menü vergeben (Rechtsklick → Rollen), aber mit Grenzen je Rang
 * (RANK_ASSIGN_LIMITS, z. B. Rang 6 bis 3). Discord kennt nur „alle Rollen unter mir“ – deshalb prüft der Bot jede
 * Rang-Änderung nach: Wer sie gemacht hat, steht im Audit-Log. Liegt sie über der Grenze der Person (oder betrifft sie
 * jemanden über der Grenze bzw. sich selbst), wird sie sofort zurückgenommen und die Person bekommt eine DM.
 * Ausgenommen: der Bot selbst, Bot-Owner, Server-Inhaber und Administratoren.
 */
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const ranksOf = roles => [...roles.values()].map(r => ({ role: r, rank: rankOfName(r.name) })).filter(x => x.rank != null);

async function changedBy(guild, userId, roleIds) {
  const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 10 }).catch(() => null);
  const entry = logs?.entries?.find(e => e.target?.id === userId && Date.now() - e.createdTimestamp < 60_000
    && e.changes?.some(c => (c.key === "$add" || c.key === "$remove") && (c.new ?? []).some(r => roleIds.includes(r.id))));
  return entry?.executor?.id ?? entry?.executorId ?? null;
}

/** Nur ein Rang pro Person: kommt ein neuer Rang dazu, werden die übrigen Rang-Rollen entfernt (z. B. 5 → 10). */
async function dropOtherRanks(member, added, after) {
  if (!added.length) return [];
  const keep = new Set(added.map(x => x.role.id)), old = after.filter(x => !keep.has(x.role.id));
  for (const x of old) await member.roles.remove(x.role, "Neuer Rang – alte Rang-Rolle entfernt").catch(() => {});
  return old.map(x => x.rank);
}

export async function guardRankChanges({ db, client, config, oldMember, member, wait = 1500 }) {
  if (member.user?.bot || oldMember?.partial || !oldMember?.roles?.cache) return null;
  const before = ranksOf(oldMember.roles.cache), after = ranksOf(member.roles.cache);
  const added = after.filter(x => !oldMember.roles.cache.has(x.role.id)), removed = before.filter(x => !member.roles.cache.has(x.role.id));
  if (!added.length && !removed.length) return null;
  if (wait) await pause(wait);
  const guild = member.guild;
  const by = await changedBy(guild, member.id, [...added, ...removed].map(x => x.role.id));
  if (by === client.user?.id) return null;
  if (!by || by === guild.ownerId || (config.BOT_OWNER_IDS ?? []).includes(by)) { await dropOtherRanks(member, added, after); return null; }
  const actor = await guild.members.fetch(by).catch(() => null);
  if (!actor || actor.permissions?.has?.(PermissionFlagsBits.Administrator)) { await dropOtherRanks(member, added, after); return null; }
  const actorRank = Math.max(0, ...ranksOf(actor.roles.cache).map(x => x.rank));
  const limit = assignLimit(actorRank, parseLimits(config.RANK_ASSIGN_LIMITS));
  const oldRank = Math.max(0, ...before.map(x => x.rank));
  const problem = by === member.id ? "Den eigenen Rang darfst du nicht ändern."
    : oldRank > limit ? `${member.displayName} hat Rang ${oldRank} – du darfst nur Ränge bis ${limit} ändern.`
    : [...added, ...removed].some(x => x.rank > limit) ? (limit ? `Du darfst Ränge nur bis Rang ${limit} vergeben.` : "Ränge vergeben dürfen erst höhere Ränge.")
    : null;
  if (!problem) return { allowed: true, by, limit, dropped: await dropOtherRanks(member, added, after) };
  const reason = `Rang-Grenze: ${problem}`;
  for (const x of added) await member.roles.remove(x.role, reason).catch(() => {});
  for (const x of removed) await member.roles.add(x.role, reason).catch(() => {});
  audit(db, guild.id, by, "rank.change_reverted", member.id, { added: added.map(x => x.rank), removed: removed.map(x => x.rank), actorRank, limit });
  await actor.send(`⚠️ Deine Rang-Änderung bei **${member.displayName}** wurde zurückgenommen: ${problem}`).catch(() => {});
  return { allowed: false, by, limit, problem };
}

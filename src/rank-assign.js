/**
 * Ränge per Bot vergeben (/rang). Discord kann „bis Rang X“ nicht abbilden, deshalb prüft der Bot selbst:
 * RANK_ASSIGN_LIMITS „6=3,7=5,8=6,9=9,10=10“ = wer Rang 6 hat, darf Ränge bis 3 vergeben usw. Niemand ändert den Rang
 * von jemandem, der über seiner Grenze steht, und niemand seinen eigenen (Bot-Owner ausgenommen).
 * Rang-Rollen werden am Namen erkannt („| 7 - Turf-Leader“); beim Setzen werden alle anderen Rang-Rollen entfernt.
 */
const RANK_ROLE = /^[\s|]*(\d{1,2})\s*-\s*\S/;
export const rankOfName = name => { const m = RANK_ROLE.exec(String(name ?? "")); return m ? Number(m[1]) : null; };

export function parseLimits(list) {
  const map = new Map();
  for (const entry of list ?? []) { const m = /^(\d{1,2})\s*=\s*(\d{1,2})$/.exec(String(entry).trim()); if (m) map.set(Number(m[1]), Number(m[2])); }
  return map;
}
/** Höchster vergebbarer Rang für jemanden mit Rang actorRank (0 = darf nichts vergeben). */
export function assignLimit(actorRank, limits) {
  let best = 0;
  for (const [rank, max] of limits) if (actorRank >= rank && max > best) best = max;
  return best;
}

export class RankAssignError extends Error {}

export async function assignRank({ guild, actor, target, rank, config, isOwner = false }) {
  const roles = [...(await guild.roles.fetch()).values()].filter(r => r && !r.managed && r.id !== guild.id);
  const rankRoles = new Map();
  for (const role of roles) { const n = rankOfName(role.name); if (n != null) rankRoles.set(n, [...(rankRoles.get(n) ?? []), role]); }
  const highest = member => Math.max(0, ...[...member.roles.cache.values()].map(r => rankOfName(r.name) ?? 0));
  const actorRank = highest(actor), current = highest(target);
  const limit = isOwner ? 99 : assignLimit(actorRank, parseLimits(config.RANK_ASSIGN_LIMITS));
  if (!limit) throw new RankAssignError(`Ränge vergeben dürfen erst höhere Ränge (dein Rang: ${actorRank || "keiner"}).`);
  if (!isOwner && target.id === actor.id) throw new RankAssignError("Deinen eigenen Rang kannst du nicht ändern.");
  if (target.user?.bot) throw new RankAssignError("Bots bekommen keinen Rang.");
  if (current > limit) throw new RankAssignError(`${target.displayName} hat Rang ${current} – du darfst nur Ränge bis ${limit} ändern.`);
  if (rank > limit) throw new RankAssignError(`Du darfst Ränge nur bis Rang ${limit} vergeben.`);
  const wanted = rank > 0 ? rankRoles.get(rank) ?? [] : [];
  if (rank > 0 && wanted.length !== 1) throw new RankAssignError(wanted.length ? `Für Rang ${rank} gibt es mehrere Rollen – bitte in Discord bereinigen.` : `Für Rang ${rank} gibt es keine Rolle („| ${rank} - …“). Tipp: /einstellungen raenge.`);
  const reason = `Rang ${rank || "entfernt"} – vergeben von ${actor.user?.tag ?? actor.id} (/rang)`;
  const remove = [...target.roles.cache.values()].filter(r => rankOfName(r.name) != null && r.id !== wanted[0]?.id);
  for (const role of remove) await target.roles.remove(role, reason);
  if (wanted[0] && !target.roles.cache.has(wanted[0].id)) await target.roles.add(wanted[0], reason);
  return { from: current, to: rank, role: wanted[0] ?? null, limit };
}

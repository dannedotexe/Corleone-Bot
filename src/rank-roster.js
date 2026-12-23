import { EmbedBuilder } from "discord.js";
import { BRAND_COLOR } from "./presentation.js";
import { rankOfName } from "./rank-assign.js";

/**
 * Rang-Übersicht wie bei Zenin (Channel CHANNEL_RANK_ROSTER, z. B. #ränge): eine Karte „Familienoberhaupt: @A ·
 * Vize-Leader: @B @C …“, die der Bot selbst aktuell hält, sobald jemand eine Rang-Rolle bekommt oder verliert.
 * Ränge kommen aus RANK_ROLES_JSON, sonst werden die Rang-Rollen am Namen erkannt („| 9 - Vize-Leader“). Höchster zuerst.
 * RANK_ROSTER_MIN_RANK (in der .env, z. B. 6) blendet niedrigere Ränge aus.
 */
export const RANK_ROSTER_PANEL_KEY = "PANEL_RANK_ROSTER";
const plain = name => String(name).replace(/^[\s|]*\d{1,2}\s*-\s*/, "").trim() || name;
const numberOf = (label, role) => rankOfName(label) ?? rankOfName(role?.name) ?? Number(/^\D{0,3}?(\d{1,2})/.exec(String(label ?? ""))?.[1] ?? 0);
const minRank = () => Number(process.env.RANK_ROSTER_MIN_RANK || 0);

/** Rang-Rollen für die Übersicht: eingestellte Ränge, sonst alle Rollen „| Nummer - Name“ (je Nummer eine). */
export function rosterRanks(guild, configured = []) {
  const set = (configured ?? []).filter(r => guild.roles.cache.has(r.roleId));
  if (set.length) return set.map(r => ({ roleId: r.roleId, label: r.label }));
  const seen = new Set(), out = [];
  for (const role of [...guild.roles.cache.values()].sort((a, b) => (b.position ?? 0) - (a.position ?? 0))) {
    const n = rankOfName(role?.name);
    if (n == null || seen.has(n) || role.managed) continue;
    seen.add(n); out.push({ roleId: role.id, label: role.name });
  }
  return out;
}

export function buildRankRoster(guild, ranks, min = minRank()) {
  const embed = new EmbedBuilder().setColor(BRAND_COLOR).setAuthor({ name: "ONYX  •  RÄNGE" }).setTitle("🏆 Ränge").setTimestamp();
  const rows = ranks.map(rank => ({ rank, role: guild.roles.cache.get(rank.roleId) })).filter(x => x.role)
    .map(x => ({ ...x, n: numberOf(x.rank.label, x.role) }))
    .filter(x => !min || x.n >= min)
    .sort((a, b) => b.n - a.n || (b.role.position ?? 0) - (a.role.position ?? 0));
  const blocks = [];
  let length = 0;
  for (const { role } of rows) {
    const members = [...role.members.values()].filter(m => !m.user?.bot).sort((a, b) => a.displayName.localeCompare(b.displayName, "de"));
    const block = `**${plain(role.name)}**\n${members.length ? members.map(m => `<@${m.id}>`).join("\n") : "–"}`;
    // Discord erlaubt 4096 Zeichen: lieber ganze Ränge weglassen als mitten in einer Erwähnung abschneiden.
    if (length + block.length + 2 > 3900) { blocks.push("…"); break; }
    blocks.push(block); length += block.length + 2;
  }
  embed.setDescription(blocks.join("\n\n") || "Noch keine Rang-Rollen gefunden (Einstellungen → Bewerbungen & Ränge → Rang-Rollen).");
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

/** Panel-Inhalt aus dem Cache des Bots (Mitglieder werden beim Start komplett geladen). */
export function rankRosterPayload({ client, config }) {
  const guild = client?.guilds?.cache?.get(config.DISCORD_GUILD_ID);
  if (!guild) return null;
  return buildRankRoster(guild, rosterRanks(guild, config.RANK_ROLES_JSON));
}

let timer = null;
/** Übersicht neu bauen, kurz gesammelt: viele Rollenwechsel hintereinander lösen nur eine Bearbeitung aus. */
export function scheduleRankRoster(refresh, delay = 3000) {
  clearTimeout(timer);
  timer = setTimeout(() => void Promise.resolve().then(refresh).catch(error => console.warn("Rang-Übersicht:", error.message)), delay);
  timer.unref?.();
}

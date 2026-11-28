import { randomUUID } from "node:crypto";
import { audit } from "../database.js";

/** Blacklist: Personen, die nicht auf den Server dürfen. Geprüft wird nur über IDs (Discord-ID, Ingame-ID) – der Name ist nur eine Notiz, weil man ihn ändern kann. */
export class BlacklistError extends Error {}
const SNOWFLAKE = /^\d{17,20}$/, INGAME = /^\d{1,10}$/;

export function createBlacklistService(db) {
  const now = () => new Date().toISOString();
  const active = guildId => db.prepare("SELECT * FROM blacklist WHERE guild_id=? AND removed_at IS NULL ORDER BY created_at DESC").all(guildId);
  /** Treffer für eine Person (Discord-ID oder Ingame-ID; ohne Ingame-ID wird die gespeicherte Verifizierung genutzt). */
  function match({ guildId, userId = null, ingameId = null }) {
    const ingame = ingameId ?? (userId ? db.prepare("SELECT ingame_id FROM member_verifications WHERE guild_id=? AND user_id=?").get(guildId, userId)?.ingame_id : null) ?? null;
    return db.prepare("SELECT * FROM blacklist WHERE guild_id=? AND removed_at IS NULL AND ((user_id IS NOT NULL AND user_id=?) OR (ingame_id IS NOT NULL AND ingame_id=?)) ORDER BY created_at LIMIT 1")
      .get(guildId, userId ?? "", ingame ?? "") ?? null;
  }
  function add({ guildId, userId, ingameId, name, reason, action = "ban", actorId }) {
    const uid = String(userId ?? "").trim() || null, ing = String(ingameId ?? "").trim() || null;
    const label = String(name ?? "").trim().slice(0, 80) || null, why = String(reason ?? "").trim();
    if (!uid && !ing) throw new BlacklistError("Bitte Discord-ID oder Ingame-ID angeben.");
    if (uid && !SNOWFLAKE.test(uid)) throw new BlacklistError("Discord-ID: 17–20 Ziffern (Rechtsklick auf die Person → „Benutzer-ID kopieren“).");
    if (ing && !INGAME.test(ing)) throw new BlacklistError("Ingame-ID: nur Ziffern.");
    if (why.length < 3 || why.length > 300) throw new BlacklistError("Grund: 3 bis 300 Zeichen.");
    if (!["kick", "ban"].includes(action)) throw new BlacklistError("Aktion: kicken oder bannen.");
    if (match({ guildId, userId: uid, ingameId: ing })) throw new BlacklistError("Diese Person steht schon auf der Blacklist.");
    const id = randomUUID();
    db.transaction(() => {
      db.prepare("INSERT INTO blacklist(id,guild_id,user_id,ingame_id,name,reason,action,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(id, guildId, uid, ing, label, why, action, actorId, now());
      audit(db, guildId, actorId, "blacklist.added", uid, { name: label, ingameId: ing, reason: why, action });
    })();
    return db.prepare("SELECT * FROM blacklist WHERE id=?").get(id);
  }
  function remove({ guildId, id, actorId }) {
    const row = db.prepare("SELECT * FROM blacklist WHERE guild_id=? AND id=? AND removed_at IS NULL").get(guildId, id);
    if (!row) throw new BlacklistError("Eintrag nicht gefunden (schon entfernt?).");
    db.transaction(() => {
      db.prepare("UPDATE blacklist SET removed_at=?,removed_by=? WHERE id=?").run(now(), actorId, id);
      audit(db, guildId, actorId, "blacklist.removed", row.user_id, { name: row.name, ingameId: row.ingame_id });
    })();
    return row;
  }
  return { active, match, add, remove };
}

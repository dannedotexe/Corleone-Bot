import test from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./helpers.js";
import { getSetting } from "../src/database.js";
import { handleClothingUpload } from "../src/clothing-card.js";

test("Kleidung: Leitung postet 2 Bilder → Karte mit Männer + Damen, Nachricht wird gelöscht", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) });
  try {
    const sent = [];
    const roles = new Map([["r8", { id: "r8", name: "| 8 - Management", position: 8 }]]);
    const guild = { id: "g", ownerId: "x", roles: { fetch: async () => roles }, members: { fetch: async () => null } };
    const channel = { id: "c", guildId: "g", name: "👕┃familien-kleidung", send: async p => { sent.push(p); return { id: "card" }; }, messages: { fetch: async () => null, delete: async () => {} } };
    const att = (name) => ({ name, url: `https://cdn.example/${name}`, contentType: "image/png" });
    let deleted = false;
    const message = { guild, guildId: "g", channelId: "c", channel, content: "", author: { id: "boss" },
      member: { id: "boss", roles: { cache: new Map([["r8", roles.get("r8")]]) }, permissions: { has: () => false } },
      attachments: new Map([["1", att("a.png")], ["2", att("b.png")]]), delete: async () => { deleted = true; } };
    const db = testDb();
    assert.equal(await handleClothingUpload({ db, message }), true);
    assert.deepEqual(sent[0].files.map(f => f.name).slice(0, 2), ["maenner.png", "damen.png"]);
    assert.equal(deleted, true);
    assert.equal(getSetting(db, "g", "CLOTHING_CARD"), "c:card");
    message.member.roles.cache = new Map();
    assert.equal(await handleClothingUpload({ db, message }), false);
  } finally { globalThis.fetch = realFetch; }
});

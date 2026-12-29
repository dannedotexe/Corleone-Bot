import test from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./helpers.js";
import { createInfoCardService, updateInfoCard, validateInfoCard } from "../src/info-cards.js";

const G = "100000000000000001";
function fakeChannel(id, name, messages) {
  const sent = [];
  const channel = {
    id, name, isTextBased: () => true, isThread: () => false, sent,
    messages: {
      fetch: async arg => {
        if (typeof arg === "string") { const m = [...messages, ...sent].find(x => x.id === arg); if (!m) throw new Error("unknown"); return m; }
        return new Map(messages.map(m => [m.id, m]));
      },
    },
    send: async payload => { const m = { id: `bot-${sent.length + 1}`, payload, edit: async p => { m.payload = p; } }; sent.push(m); return m; },
  };
  return channel;
}

test("Info-Karte: Prüfung", () => {
  assert.throws(() => validateInfoCard({}), /Titel oder Text/);
  assert.throws(() => validateInfoCard({ description: "@everyone hallo" }), /everyone/);
  assert.equal(validateInfoCard({ title: "a", color: "zzz" }).color, "#8a46f0");
});

test("Info-Karte: optionales Bild (nur https)", async () => {
  const { infoCardPayload } = await import("../src/info-cards.js");
  const card = validateInfoCard({ title: "a", imageUrl: "https://example.org/banner.png" });
  assert.equal(infoCardPayload(card).embeds[0].data.image.url, "https://example.org/banner.png");
  assert.throws(() => validateInfoCard({ title: "a", imageUrl: "http://example.org/x.png" }), /https/);
  assert.equal(infoCardPayload(validateInfoCard({ title: "a" })).embeds[0].data.image, undefined);
});

test("Info-Karten in altem Weiß werden auf das Kovac-Blau umgefärbt, andere Farben bleiben", async () => {
  const { createInfoCardService, recolorInfoCards } = await import("../src/info-cards.js");
  const { testDb } = await import("./helpers.js");
  const db = testDb(), svc = createInfoCardService(db), edits = [];
  const a = svc.insert({ guildId: "g", channelId: "c", messageId: "m1", card: { title: "Auszahlung", color: "#f2f2f2" }, actorId: "u" });
  svc.insert({ guildId: "g", channelId: "c", messageId: "m2", card: { title: "Rot", color: "#ff0000" }, actorId: "u" });
  const client = { channels: { fetch: async () => ({ send: async () => ({ id: "x" }), messages: { fetch: async id => ({ edit: async p => edits.push([id, p.embeds[0].toJSON().color]) }) } }) } };
  assert.equal(await recolorInfoCards({ db, client, guildId: "g", actorId: "bot" }), 1);
  assert.deepEqual(edits, [["m1", 0x8a46f0]]);
  assert.equal(svc.get("g", a.id).card.color, "#8a46f0");
  assert.equal(await recolorInfoCards({ db, client, guildId: "g", actorId: "bot" }), 0, "nur einmal");
});

test("Info-Karten aus Onyx-Zeiten: Name, Farbe und alter Banner-Link werden auf Kovac umgestellt", async () => {
  const { modernizeCard } = await import("../src/info-cards.js");
  const card = { title: "💰 Event-Auszahlungen", description: "Text", footer: "Onyx •  AUSZAHLUNGEN", author: "ONYX  •  INFO", imageUrl: "https://onyx.130-61-188-221.sslip.io/assets/onyx-banner.png", color: "#8a46f0" };
  const next = modernizeCard(card, "https://kovac.example/");
  assert.equal(next.footer, "Kovac •  AUSZAHLUNGEN");
  assert.equal(next.author, "KOVAC  •  INFO");
  assert.equal(next.imageUrl, "https://kovac.example/assets/kovac-banner.png");
  assert.equal(next.color, "#8a46f0");
  assert.equal(modernizeCard(next, "https://kovac.example/"), null, "nichts mehr zu tun");
  assert.equal(modernizeCard({ ...card, imageUrl: "https://cdn.example/eigenes.png", footer: "x", author: "" }, "")?.imageUrl, undefined);
});

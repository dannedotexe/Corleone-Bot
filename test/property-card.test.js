import test from "node:test";
import assert from "node:assert/strict";
import { MessageFlags } from "discord.js";
import { propertyCardPayload, PROPERTY_ACCENT } from "../src/property-card.js";

test("Immobilien-Karte: Bild oben, Titel, Standort, Infos; fehlende Angaben weggelassen", () => {
  const p = propertyCardPayload({ number: "1150", location: "Rancho – Jamestown St", owner: "Joe Krasniqi", image: "https://x.example/haus.jpg" });
  assert.equal(p.flags, MessageFlags.IsComponentsV2);
  const c = p.components[0].toJSON();
  assert.equal(c.accent_color, PROPERTY_ACCENT);
  const types = c.components.map(x => x.type);
  assert.deepEqual(types, [10, 12, 10, 14, 10]);
  const text = c.components.filter(x => x.type === 10).map(x => x.content).join("\n");
  assert.match(text, /## Haus #1150/); assert.match(text, /Rancho – Jamestown St/); assert.match(text, /Joe Krasniqi/);
  assert.doesNotMatch(text, /STATUS|KATEGORIE|IMMOBILIEN/); assert.match(text, /^# Familien Anwesen/); assert.match(text, /HAUSNUMMER/);
  const empty = propertyCardPayload({}).components[0].toJSON();
  assert.ok(!empty.components.some(x => x.type === 12));
  assert.match(empty.components.map(x => x.content ?? "").join("\n"), /Standort unbekannt[\s\S]*Noch keiner/);
});

test("Unternehmens-Karte: Titel, Foto (auch attachment://), Name, Route, Infos", async () => {
  const { businessCardPayload } = await import("../src/property-card.js");
  const c = businessCardPayload({ name: "Pineapple Plantation 3", image: "attachment://plantage.png", route: "M -> Familie -> Route festlegen", info: [["Gießen", "XX:31 – XX:59 Uhr", "Nur während dieser Uhrzeit"]] }).components[0].toJSON();
  assert.deepEqual(c.components.map(x => x.type), [10, 12, 10, 14, 10]);
  const text = c.components.filter(x => x.type === 10).map(x => x.content).join("\n");
  assert.match(text, /^# Unternehmen/); assert.match(text, /## Pineapple Plantation 3/); assert.match(text, /M → Familie → Route festlegen/); assert.match(text, /GIESSEN|GIEßEN/);
});

test("Kleidungs-Karte: Titel, Männer und Damen mit Bild nebeneinander (ohne Extra-Überschrift)", async () => {
  const { clothingCardPayload } = await import("../src/property-card.js");
  const c = clothingCardPayload({ sections: [{ title: "👔 Männer", image: "attachment://m.png" }, { title: "👗 Damen", image: "attachment://d.png" }], color: null }).components[0].toJSON();
  assert.deepEqual(c.components.map(x => x.type), [10, 12]);
  assert.equal(c.components[1].items.length, 2);
  assert.deepEqual(c.components[1].items.map(i => i.description), ["👔 Männer", "👗 Damen"]);
  assert.match(c.components[0].content, /^# Familien-Kleidung/);
});

test("Kleidungs-Karte zeigt die Fam-Farbe (RGB + HEX)", async () => {
  const { clothingCardPayload } = await import("../src/property-card.js");
  const c = clothingCardPayload({ image: "attachment://k.png", color: "575757" }).components[0].toJSON();
  const text = c.components.filter(x => x.type === 10).map(x => x.content).join("\n");
  assert.match(text, /Fam-Farbe/); assert.match(text, /87, 87, 87/); assert.match(text, /#575757/);
});

test("Fam-Farbe: Name, Farbkreis, Code-Blöcke, Kopier-Knöpfe; Unternehmen mit kleinem Foto", async () => {
  const { clothingCardPayload, businessCardPayload, famColorReply } = await import("../src/property-card.js");
  const c = clothingCardPayload({ image: "attachment://k.png", color: "575757", colorName: "Zenin-Grau", swatch: "attachment://f.png" }).components[0].toJSON();
  const json = JSON.stringify(c);
  assert.match(json, /Zenin-Grau/); assert.match(json, /famcolor:hex/); assert.match(json, /```\\n#575757\\n```/);
  assert.ok(c.components.some(x => x.type === 9 && x.accessory?.type === 11));
  assert.equal(famColorReply("famcolor:hex", "575757"), "#575757");
  assert.equal(famColorReply("famcolor:rgb", "575757"), "87, 87, 87");
  const b = businessCardPayload({ name: "X", image: "attachment://p.png", thumbnail: true }).components[0].toJSON();
  assert.ok(b.components.some(x => x.type === 9) && !b.components.some(x => x.type === 12));
});

test("Haus-Karte: Foto als Datei, Standortzeile weglassbar", () => {
  const card = propertyCardPayload({ number: "540", location: null, owner: "Familie Zenin", image: "attachment://haus-540.jpg" });
  const json = JSON.stringify(card.components.map(c => c.toJSON()));
  assert.match(json, /attachment:\/\/haus-540\.jpg/);
  assert.match(json, /Haus #540/);
  assert.doesNotMatch(json, /📍/);
  assert.match(json, /Familie Zenin/);
});

test("/karte unternehmen: Infos „Titel: Wert | Titel: Wert“ werden zerlegt", async () => {
  const { parseInfo } = await import("../src/commands/cards.js");
  assert.deepEqual(parseInfo("Gießen: XX:31 – XX:59 Uhr | Ernte: alle 2 Std. | ohne Wert"), [["Gießen", "XX:31 – XX:59 Uhr"], ["Ernte", "alle 2 Std."]]);
  assert.deepEqual(parseInfo(""), []);
});

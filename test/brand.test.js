import test from "node:test";
import assert from "node:assert/strict";

process.env.FAMILY_NAME = "Testfam";
const { brandText, brandDeep, installBrand } = await import("../src/brand.js");
const { EmbedBuilder, ModalBuilder, MessagePayload, ButtonBuilder, ActionRowBuilder, ButtonStyle, TextInputBuilder, TextInputStyle } = await import("discord.js");
const { buildCommands } = await import("../src/commands/definitions.js");

test("Fam-Name: Texte, Karten, Knöpfe, Fenster und Befehle zeigen den eingestellten Namen", () => {
  assert.equal(brandText("KOVAC  •  KONTO – Bei Kovac"), "TESTFAM  •  KONTO – Bei Testfam");
  const row = brandDeep(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("kovac:Kovac").setLabel("Kovac-Website").setStyle(ButtonStyle.Primary)).toJSON());
  assert.equal(row.components[0].label, "Testfam-Website"); assert.equal(row.components[0].custom_id, "kovac:Kovac", "Kennungen bleiben");
  installBrand();
  const payload = new MessagePayload({ client: { options: { jsonTransformer: x => x } } }, { content: "Hallo Kovac", embeds: [new EmbedBuilder().setAuthor({ name: "KOVAC  •  EVENTS" }).setTitle("Kovac-Event")] }).resolveBody();
  assert.equal(payload.body.content, "Hallo Testfam");
  assert.equal(payload.body.embeds[0].author.name, "TESTFAM  •  EVENTS");
  assert.equal(new ModalBuilder().setCustomId("x").setTitle("Kovac Bewerbung").addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("a").setLabel("A").setStyle(TextInputStyle.Short))).toJSON().title, "Testfam Bewerbung");
  assert.ok(!JSON.stringify(buildCommands()).includes("Kovac"), "Befehlsbeschreibungen ohne Kovac");
});

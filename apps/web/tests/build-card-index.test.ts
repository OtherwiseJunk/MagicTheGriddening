import { describe, it, expect, afterEach } from "vitest";
import { writeFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { buildCardIndex } from "@griddening/shared";


const tmpFiles: string[] = [];

afterEach(async () => {
  await Promise.all(tmpFiles.splice(0).map((f) => rm(f, { force: true })));
});

async function indexOf(cards: Record<string, unknown>[]) {
  const dir = await mkdtemp(path.join(tmpdir(), "bci-"));
  const file = path.join(dir, "bulk.jsonl.gz");
  tmpFiles.push(file);
  const jsonl = cards.map((c) => JSON.stringify(c)).join("\n");
  await writeFile(file, gzipSync(jsonl));
  return buildCardIndex(file);
}

// Minimal paper/English card with required fields filled in.
function card(over: Record<string, unknown>): Record<string, unknown> {
  return {
    name: "Default Name",
    oracle_id: "default-oracle",
    lang: "en",
    games: ["paper"],
    type_line: "Creature",
    colors: [],
    cmc: 0,
    rarity: "common",
    oracle_text: "",
    set: "xxx",
    set_name: "Default Set",
    set_type: "expansion",
    released_at: "2020-01-01",
    image_uris: { png: "https://img/default.png" },
    ...over,
  };
}

describe("buildCardIndex behavior matrix", () => {
  it("merges artists, sets, and rarities across all printings of one oracle_id", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "bop", name: "Birds of Paradise", rarity: "rare", artist: "Mark Poole", set: "lea" }),
      card({ oracle_id: "bop", name: "Birds of Paradise", rarity: "rare", artist: "Mark Poole", set: "2ed" }),
      card({ oracle_id: "bop", name: "Birds of Paradise", rarity: "rare", artist: "Stephen Andrade", set: "m10" }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].artists.sort()).toEqual(["Mark Poole", "Stephen Andrade"]);
    expect(cards[0].sets.sort()).toEqual(["2ed", "lea", "m10"]);
    expect(cards[0].rarities).toEqual(["rare"]);
  });

  it("uses the first English printing in stream order for static fields", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "x", name: "First Name", type_line: "Instant", set: "aaa", image_uris: { png: "https://img/first.png" } }),
      card({ oracle_id: "x", name: "Second Name", type_line: "Sorcery", set: "bbb", image_uris: { png: "https://img/second.png" } }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe("First Name");
    expect(cards[0].type_line).toBe("Instant");
    expect(cards[0].imagePng).toBe("https://img/first.png");
  });

  it("collects non-English names into localizedNames of the matching oracle_id", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "lb", name: "Lightning Bolt" }),
      card({ oracle_id: "lb", name: "稲妻", lang: "ja" }),
      card({ oracle_id: "lb", name: "Blitzschlag", lang: "de" }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe("Lightning Bolt");
    expect(cards[0].localizedNames.sort()).toEqual(["Blitzschlag", "稲妻"]);
  });

  it("drops an oracle_id that has only non-English printings", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "en-card", name: "English Only" }),
      card({ oracle_id: "ja-only", name: "日本語のみ", lang: "ja" }),
    ]);
    expect(cards.map((c) => c.name)).toEqual(["English Only"]);
  });

  it("merges null-oracle_id English printings into the canonical card by name", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "goyf", name: "Tarmogoyf", artist: "Justin Murray", set: "fut" }),
      card({ oracle_id: undefined, name: "Tarmogoyf", artist: "Promo Artist", set: "promo", rarity: "mythic" }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].artists.sort()).toEqual(["Justin Murray", "Promo Artist"]);
    expect(cards[0].sets.sort()).toEqual(["fut", "promo"]);
    expect(cards[0].rarities.sort()).toEqual(["common", "mythic"]);
  });

  it("derives colors from the union of face colors when top-level colors is absent", async () => {
    const { cards } = await indexOf([
      card({
        oracle_id: "dfc",
        name: "Valki, God of Lies",
        colors: undefined,
        card_faces: [
          { name: "Valki, God of Lies", colors: ["B"] },
          { name: "Tibalt, Cosmic Impostor", colors: ["R"] },
        ],
      }),
    ]);
    expect(cards[0].colors.sort()).toEqual(["B", "R"]);
  });

  it("treats a multi-faced card with colorless faces as colorless, ignoring color_identity (Pathway lands)", async () => {
    const { cards } = await indexOf([
      card({
        oracle_id: "pathway",
        name: "Needleverge Pathway // Pillarverge Pathway",
        layout: "modal_dfc",
        colors: undefined,
        color_identity: ["R", "W"],
        card_faces: [
          { name: "Needleverge Pathway", colors: [] },
          { name: "Pillarverge Pathway", colors: [] },
        ],
      }),
    ]);
    expect(cards[0].colors).toEqual([]);
  });

  it("populates faceNames for multi-faced cards and leaves them empty otherwise", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "single", name: "Single Faced" }),
      card({
        oracle_id: "dfc2",
        name: "Front // Back",
        card_faces: [{ name: "Front" }, { name: "Back" }],
      }),
    ]);
    const byName = Object.fromEntries(cards.map((c) => [c.name, c]));
    expect(byName["Single Faced"].faceNames).toEqual([]);
    expect(byName["Front // Back"].faceNames).toEqual(["Front", "Back"]);
  });

  it("joins face oracle_text with newlines when top-level oracle_text is absent", async () => {
    const { cards } = await indexOf([
      card({
        oracle_id: "dfc3",
        name: "Two Texts",
        oracle_text: undefined,
        card_faces: [
          { name: "A", oracle_text: "Front text." },
          { name: "B", oracle_text: "Back text." },
        ],
      }),
    ]);
    expect(cards[0].oracle_text).toBe("Front text.\nBack text.");
  });

  it("falls back to /card-not-found.png when no image is present", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "noimg", name: "No Image", image_uris: undefined }),
    ]);
    expect(cards[0].imagePng).toBe("/card-not-found.png");
  });

  it("never derives colors from color_identity when neither card nor faces declare colors", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "devoid", name: "Identity Only", colors: undefined, color_identity: ["G"] }),
    ]);
    expect(cards[0].colors).toEqual([]);
  });

  it("excludes non-gameplay layouts (tokens, art series, emblems, schemes, planes, vanguards, dfts)", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "real", name: "Real Card", layout: "normal" }),
      card({ oracle_id: "art", name: "Real Card // Real Card", layout: "art_series", type_line: "Card // Card" }),
      card({ oracle_id: "tok", name: "Goblin", layout: "token" }),
      card({ oracle_id: "dft", name: "Zombie // Zombie", layout: "double_faced_token" }),
      card({ oracle_id: "emb", name: "Chandra Emblem", layout: "emblem" }),
      card({ oracle_id: "sch", name: "Scheme A", layout: "scheme" }),
      card({ oracle_id: "pln", name: "Naya", layout: "planar" }),
      card({ oracle_id: "van", name: "Avatar X", layout: "vanguard" }),
    ]);
    expect(cards.map((c) => c.name)).toEqual(["Real Card"]);
  });

  it("keeps real gameplay layouts (normal, split, transform, reversible_card)", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "n", name: "Normal Card", layout: "normal" }),
      card({ oracle_id: "s", name: "Bind // Liberate", layout: "split" }),
      card({ oracle_id: "t", name: "Delver // Aberration", layout: "transform" }),
      card({ oracle_id: "rv", name: "Rev A // Rev B", layout: "reversible_card" }),
    ]);
    expect(cards.map((c) => c.name).sort()).toEqual(
      ["Bind // Liberate", "Delver // Aberration", "Normal Card", "Rev A // Rev B"].sort(),
    );
  });

  it("excludes non-paper cards entirely", async () => {
    const { cards } = await indexOf([
      card({ oracle_id: "paper", name: "Paper Card" }),
      card({ oracle_id: "digital", name: "Arena Card", games: ["arena", "mtgo"] }),
    ]);
    expect(cards.map((c) => c.name)).toEqual(["Paper Card"]);
  });

  // Scryfall's a: search includes digital printings (e.g. Chris Rahn's MTGO-only Black Lotus)
  it.each([
    ["after", false],
    ["before", true],
  ])("credits artists from digital printings streamed %s the paper printing", async (_, digitalFirst) => {
    const paper = card({ oracle_id: "lotus", name: "Black Lotus", artist: "Christopher Rush", set: "lea", rarity: "rare" });
    const digital = card({
      oracle_id: "lotus",
      name: "Black Lotus",
      artist: "Chris Rahn",
      set: "vma",
      rarity: "bonus",
      games: ["mtgo"],
    });
    const { cards, sets } = await indexOf(digitalFirst ? [digital, paper] : [paper, digital]);
    expect(cards).toHaveLength(1);
    expect(cards[0].artists.sort()).toEqual(["Chris Rahn", "Christopher Rush"]);
    expect(cards[0].sets).toEqual(["lea"]);
    expect(cards[0].rarities).toEqual(["rare"]);
    expect(sets.map((s) => s.code)).toEqual(["lea"]);
  });

  it("returns a deduplicated set list built from English printings", async () => {
    const { sets } = await indexOf([
      card({ oracle_id: "a", name: "A", set: "lea", set_name: "Alpha", set_type: "core" }),
      card({ oracle_id: "b", name: "B", set: "lea", set_name: "Alpha", set_type: "core" }),
      card({ oracle_id: "c", name: "C", set: "m10", set_name: "Magic 2010", set_type: "core" }),
    ]);
    expect(sets.map((s) => s.code).sort()).toEqual(["lea", "m10"]);
    const alpha = sets.find((s) => s.code === "lea")!;
    expect(alpha.name).toBe("Alpha");
  });
});

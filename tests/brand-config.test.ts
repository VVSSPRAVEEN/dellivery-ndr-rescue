import { describe, expect, it } from "vitest";
import { languageForTurn } from "../src/server/conversation.js";
import { renderGreeting } from "../src/server/templates.js";

describe("brand language enforcement", () => {
  it("keeps replies inside the languages configured for the brand", () => {
    expect(languageForTurn("en", "hi", ["en"])).toBe("en");
    expect(languageForTurn("en", "ta", ["en"])).toBe("en");
    expect(languageForTurn("en", "hinglish", ["en"])).toBe("en");
  });

  it("allows language switching when the detected language is configured", () => {
    expect(languageForTurn("en", "hi", ["en", "hi"])).toBe("hi");
    expect(languageForTurn("hi", "ta", ["hi", "ta"])).toBe("ta");
    expect(languageForTurn("en", "hinglish", ["en", "hinglish"])).toBe("hinglish");
  });

  it("keeps the current language when the interpreter did not detect one", () => {
    expect(languageForTurn("hi", null, ["hi", "en"])).toBe("hi");
    expect(languageForTurn("hi", "en", ["en"])).toBe("en");
  });

  it("falls back to the first configured language when neither is allowed", () => {
    expect(languageForTurn("hi", null, ["ta"])).toBe("ta");
    expect(languageForTurn("hi", "ta", ["en", "hinglish"])).toBe("en");
  });
});

describe("brand tone enforcement", () => {
  const base = {
    name: "Asha Rao",
    brand: "Bewakoof",
    language: "en" as const,
    reasonCode: "CUSTOMER_NOT_REACHABLE",
  };

  it("applies each configured tone to the branded greeting", () => {
    expect(renderGreeting({ ...base, tone: "friendly" })).toMatch(/^Hi Asha, /);
    expect(renderGreeting({ ...base, tone: "formal" })).toMatch(/^Dear Asha, /);
    expect(renderGreeting({ ...base, tone: "playful" })).toMatch(/^Hey Asha! /);
  });
});

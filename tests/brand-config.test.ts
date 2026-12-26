import { describe, expect, it } from "vitest";
import { languageForTurn } from "../src/server/conversation.js";
import { renderGreeting } from "../src/server/templates.js";

describe("brand language enforcement", () => {
  it("keeps replies inside the languages configured for the brand", () => {
    expect(languageForTurn("en", "कल शाम को भेज दीजिए", ["en"])).toBe("en");
    expect(languageForTurn("en", "நாளை மாலை அனுப்புங்கள்", ["en"])).toBe("en");
    expect(languageForTurn("en", "kal shaam bhejo", ["en"])).toBe("en");
  });

  it("allows language switching when the detected language is configured", () => {
    expect(languageForTurn("en", "कल शाम को भेज दीजिए", ["en", "hi"])).toBe("hi");
    expect(languageForTurn("hi", "நாளை மாலை அனுப்புங்கள்", ["hi", "ta"])).toBe("ta");
    expect(languageForTurn("en", "kal shaam bhejo", ["en", "hinglish"])).toBe("hinglish");
  });

  it("preserves the current language for short Latin confirmations while allowed", () => {
    expect(languageForTurn("hi", "Yes", ["hi", "en"])).toBe("hi");
    expect(languageForTurn("hi", "Yes", ["en"])).toBe("en");
  });

  it("falls back to a configured language when the current one is no longer allowed", () => {
    expect(languageForTurn("hi", "theek hai", ["ta"])).toBe("ta");
    expect(languageForTurn("hi", "Yes", ["en", "hinglish"])).toBe("en");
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

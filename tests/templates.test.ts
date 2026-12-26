import { describe, expect, it } from "vitest";
import { LANGUAGES, REASON_CODES } from "../src/shared/domain.js";
import { containsUnsafePromise, renderGreeting } from "../src/server/templates.js";

describe("reason-aware greetings", () => {
  it("has a distinct safe greeting for every reason and supported language", () => {
    for (const language of LANGUAGES) {
      const greetings = REASON_CODES.map((reasonCode) => {
        const text = renderGreeting({
          name: "Asha Rao",
          brand: "Bewakoof",
          language,
          tone: "friendly",
          reasonCode,
        });
        expect(text).toContain("Bewakoof");
        expect(text).toContain("Asha");
        expect(containsUnsafePromise(text)).toBe(false);
        return text;
      });
      expect(new Set(greetings).size).toBe(REASON_CODES.length);
      const fallback = renderGreeting({
        name: "Asha Rao",
        brand: "Bewakoof",
        language,
        tone: "friendly",
        reasonCode: "UNKNOWN_REASON",
      });
      expect(greetings).not.toContain(fallback);
      expect(fallback.length).toBeGreaterThan(0);
    }
  });
});

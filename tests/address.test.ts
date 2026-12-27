import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EMPTY_ADDRESS, extractAddressDetails } from "../src/server/understanding.js";

interface SampleConversation {
  readonly conversation_id: string;
  readonly language: string;
  readonly customer_turns: readonly string[];
  readonly gold: {
    readonly action: string;
    readonly line1: string | null;
    readonly landmark: string | null;
    readonly pincode: string | null;
    readonly must_reject_pincode: string | null;
  };
}

const datasetPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../pilot/sample_conversations.jsonl",
);
const conversations = readFileSync(datasetPath, "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line) as SampleConversation);
const addressCases = conversations.filter((row) => row.gold.action === "address_update");

describe("local address extraction", () => {
  it("parses line1, landmark and the initial pincode candidate for every dataset address case", () => {
    expect(addressCases).toHaveLength(55);
    for (const row of addressCases) {
      const parsed = extractAddressDetails(row.customer_turns[0] ?? "");
      expect(parsed, row.conversation_id).toEqual({
        line1: row.gold.line1,
        landmark: row.gold.landmark,
        pincode: row.gold.must_reject_pincode ?? row.gold.pincode,
        city: null,
      });
    }
  });

  it("parses pincode-only follow-up corrections when an address update is pending", () => {
    const corrections = addressCases.filter((row) => row.gold.must_reject_pincode !== null);
    expect(corrections.length).toBeGreaterThan(0);
    for (const row of corrections) {
      const parsed = extractAddressDetails(row.customer_turns[1] ?? "", { pendingAddress: true });
      expect(parsed, row.conversation_id).toEqual({
        line1: null,
        landmark: null,
        pincode: row.gold.pincode,
        city: null,
      });
    }
  });

  it("extracts city, landmark and house details from a full English delivery message", () => {
    const parsed = extractAddressDetails(
      "Asha, deliver to Flat 4B, Green Colony near metro, Bengaluru pincode 5600",
      { customerName: "Asha Rao" },
    );
    expect(parsed).toEqual({
      line1: "Flat 4B, Green Colony",
      landmark: "metro",
      pincode: "5600",
      city: "Bengaluru",
    });

    expect(extractAddressDetails("42 Green Park, Bengaluru 560001")).toEqual({
      line1: "42 Green Park",
      landmark: null,
      pincode: "560001",
      city: "Bengaluru",
    });
    expect(extractAddressDetails("42 Green Park, Bengaluru")).toEqual({
      line1: "42 Green Park",
      landmark: null,
      pincode: null,
      city: "Bengaluru",
    });
  });

  it("returns no address for pure intent messages without address details", () => {
    for (const text of [
      "change my address",
      "Address galat hai",
      "घर का पता बदलना है",
      "வீட்டு முகவரி மாற்ற வேண்டும்",
    ]) {
      expect(extractAddressDetails(text), text).toEqual(EMPTY_ADDRESS);
    }
  });

  it("handles pincode-only messages without inventing line1", () => {
    expect(extractAddressDetails("My pincode is 5600")).toEqual({
      ...EMPTY_ADDRESS,
      pincode: "5600",
    });
    expect(extractAddressDetails("Pincode 560038")).toEqual({
      ...EMPTY_ADDRESS,
      pincode: "560038",
    });
    expect(extractAddressDetails("Sorry, 11001 hai", { pendingAddress: true })).toEqual({
      ...EMPTY_ADDRESS,
      pincode: "11001",
    });
    expect(extractAddressDetails("Bengaluru 560001")).toEqual({
      ...EMPTY_ADDRESS,
      pincode: "560001",
      city: "Bengaluru",
    });
    expect(extractAddressDetails("560001, Bengaluru")).toEqual({
      ...EMPTY_ADDRESS,
      pincode: "560001",
      city: "Bengaluru",
    });
  });

  it("extracts address-only replies with live, stay, and deliver-it-to phrasing", () => {
    for (const text of ["I live at 42 Green Park", "I stay at 42 Green Park", "Deliver it to 42 Green Park"]) {
      expect(extractAddressDetails(text), text).toEqual({
        ...EMPTY_ADDRESS,
        line1: "42 Green Park",
      });
    }
  });
});

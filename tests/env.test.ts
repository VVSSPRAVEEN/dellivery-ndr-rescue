import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { loadEnvFileIfPresent } from "../src/server/env.js";

const configEnv = {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  APP_SECRET: "config-test-application-secret-0123456789",
  SESSION_SECRET: "config-test-session-secret-0123456789",
};

describe("loadEnvFileIfPresent", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("returns false when the file does not exist and leaves target untouched", () => {
    const target: NodeJS.ProcessEnv = { EXISTING: "keep" };
    const loaded = loadEnvFileIfPresent(
      join(tmpdir(), `missing-ndr-env-${Date.now()}-${Math.random()}.env`),
      target,
    );
    expect(loaded).toBe(false);
    expect(target).toEqual({ EXISTING: "keep" });
  });

  it("parses supported syntax and never overrides existing environment variables", () => {
    const dir = mkdtempSync(join(tmpdir(), "ndr-env-"));
    dirs.push(dir);
    const file = join(dir, ".env");
    writeFileSync(
      file,
      [
        "# comment",
        "NDR_ENV_A=first",
        "export NDR_ENV_B='two words'",
        'NDR_ENV_C="line1\\nline2\\tindented \\"quoted\\""',
        "NDR_ENV_D=value # inline comment",
        "NDR_ENV_EMPTY=",
        "NDR_ENV_EXISTING=from-file",
        "NOT VALID LINE",
        "1BAD=skip",
      ].join("\n"),
    );
    const target: NodeJS.ProcessEnv = { NDR_ENV_EXISTING: "from-process" };

    expect(loadEnvFileIfPresent(file, target)).toBe(true);
    expect(target.NDR_ENV_A).toBe("first");
    expect(target.NDR_ENV_B).toBe("two words");
    expect(target.NDR_ENV_C).toBe('line1\nline2\tindented "quoted"');
    expect(target.NDR_ENV_D).toBe("value");
    expect(target.NDR_ENV_EMPTY).toBe("");
    expect(target.NDR_ENV_EXISTING).toBe("from-process");
    expect(target["NOT VALID LINE"]).toBeUndefined();
    expect(target["1BAD"]).toBeUndefined();
  });
});

describe("public voice callback configuration", () => {
  it("uses PUBLIC_BASE_URL, otherwise falls back to RENDER_EXTERNAL_URL", () => {
    expect(
      loadConfig({
        ...configEnv,
        PUBLIC_BASE_URL: "https://public.example.test/",
        RENDER_EXTERNAL_URL: "https://render.example.test/",
      }).publicBaseUrl,
    ).toBe("https://public.example.test");
    expect(
      loadConfig({ ...configEnv, RENDER_EXTERNAL_URL: "https://render.example.test/" })
        .publicBaseUrl,
    ).toBe("https://render.example.test");
    expect(
      loadConfig({
        ...configEnv,
        PUBLIC_BASE_URL: "",
        RENDER_EXTERNAL_URL: "https://render.example.test/",
      }).publicBaseUrl,
    ).toBe("https://render.example.test");
    expect(loadConfig(configEnv).publicBaseUrl).toBe("");
  });

  it("rejects non-HTTPS public callback origins or origins with a path", () => {
    expect(() =>
      loadConfig({ ...configEnv, PUBLIC_BASE_URL: "http://public.example.test" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...configEnv, PUBLIC_BASE_URL: "https://public.example.test/app" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...configEnv, PUBLIC_BASE_URL: "https://user:pass@public.example.test" }),
    ).toThrow();
  });
});

describe("demo redirect phone configuration", () => {
  it("defaults to no redirect and accepts a blank value", () => {
    expect(loadConfig(configEnv).demoRedirectPhone).toBeNull();
    expect(
      loadConfig({ ...configEnv, DEMO_REDIRECT_PHONE: "   " }).demoRedirectPhone,
    ).toBeNull();
  });

  it("accepts an Indian mobile number and trims surrounding whitespace", () => {
    expect(
      loadConfig({ ...configEnv, DEMO_REDIRECT_PHONE: " +919876543210 " }).demoRedirectPhone,
    ).toBe("+919876543210");
  });

  it("rejects non-Indian or malformed redirect numbers", () => {
    expect(() =>
      loadConfig({ ...configEnv, DEMO_REDIRECT_PHONE: "+14155552671" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...configEnv, DEMO_REDIRECT_PHONE: "9876543210" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...configEnv, DEMO_REDIRECT_PHONE: "+915876543210" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...configEnv, DEMO_REDIRECT_PHONE: "+91987654321" }),
    ).toThrow();
  });
});

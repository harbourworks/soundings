import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AnswerKey, diffAgainstKey } from "../src/evidence/answer-key.js";
import { EvidenceFile } from "../src/evidence/schema.js";
import { assertNoLeaks, createGuard, loadEnvValues } from "../src/evidence/redact.js";
import { scan } from "../src/scanner/scan.js";
import { cleanupProjects, project, rand } from "./helpers.js";

cleanupProjects();

const ROOT = resolve(__dirname, "../fixtures");
const NOW = new Date("2026-11-11T11:30:00Z");
const names = ["notes-saas", "express-pg", "static-site", "fastapi-rag", "next-prisma", "hono-drizzle", "django-pg", "fetch-ai"];

describe.each(names)("scanning the %s fixture", (name) => {
  const key = AnswerKey.parse(JSON.parse(readFileSync(join(ROOT, "expected", `${name}.json`), "utf8")));
  const run = () => scan({ root: join(ROOT, "apps", name), now: NOW });

  it("matches its answer key exactly, decoys included", () => {
    const d = diffAgainstKey(run().evidence, key);
    expect(d).toEqual({ missing: [], unexpected: [], decoysReported: [], missingUnknowns: [], unexpectedUnknowns: [] });
  });

  it("produces a valid evidence file with the expected stack", () => {
    const { evidence } = run();
    expect(EvidenceFile.safeParse(evidence).success).toBe(true);
    expect(evidence.project.languages).toEqual(key.project.languages);
    expect(evidence.project.frameworks).toEqual(key.project.frameworks);
  });

  it("gives the same file every time", () => {
    expect(JSON.stringify(run().evidence)).toBe(JSON.stringify(run().evidence));
  });

  it("finishes in under 10 seconds", () => {
    expect(run().ms).toBeLessThan(10_000);
  });

  it("records what it ran and what it skipped, with reasons", () => {
    const { scan: s } = run().evidence;
    expect(s.detectorsRun.length).toBeGreaterThan(0);
    expect(s.detectorsSkipped.every((x) => x.reason.length > 0)).toBe(true);
  });
});

describe("OpenAI prompts in the notes-saas fixture", () => {
  // Facts with the same claim merge into one, so the answer key alone can't tell which calls a
  // data-flow fact points to. Pin the locations: the fixed-prompt calls in lib/sample-content.ts are a decoy.
  const flows = () => scan({ root: join(ROOT, "apps", "notes-saas"), now: NOW }).evidence.facts.filter((f) => f.kind === "data_flow");

  it("points at each call that sends user text, at the call line, with high confidence", () => {
    expect(flows().map((f) => ({ subject: f.subject, confidence: f.confidence, locations: f.locations }))).toEqual([
      {
        subject: "OpenAI",
        confidence: "high",
        locations: [
          { file: "app/api/summarise/route.ts", line: 8 },
          { file: "lib/cover-image.ts", line: 7 },
          { file: "lib/note-tags.ts", line: 8 },
        ],
      },
    ]);
  });

  it("does not report the fixed-prompt images.generate and responses.parse calls", () => {
    expect(flows().flatMap((f) => f.locations).filter((l) => l.file === "lib/sample-content.ts")).toEqual([]);
  });
});

describe("Gemini prompts passed positionally", () => {
  // The answer key can't hold a per-file decoy for a subject that also has a real flow, so these pin
  // the locations: the fixed-text calls in src/models/gemini-warmup.ts and app/warmup.py are decoys.
  const flows = (name: string) =>
    scan({ root: join(ROOT, "apps", name), now: NOW })
      .evidence.facts.filter((f) => f.kind === "data_flow" && f.subject === "Google AI")
      .map((f) => ({ confidence: f.confidence, claim: f.claim, locations: f.locations }));
  const claim = "Text taken from a request or function input is included in prompts sent to Google AI.";

  it("points at the generateContent and generateContentStream calls that send user text, not the fixed-text warm-up", () => {
    expect(flows("express-pg")).toEqual([
      { confidence: "high", claim, locations: [{ file: "src/models/gemini-answer.ts", line: 7 }, { file: "src/models/gemini-outline.ts", line: 7 }] },
    ]);
  });

  it("points at the Python generate_content call that sends user text, not the fixed-text warm-up", () => {
    expect(flows("fastapi-rag")).toEqual([{ confidence: "high", claim, locations: [{ file: "app/summarise.py", line: 7 }] }]);
  });
});

describe("privacy", () => {
  it("never lets a secret from the project reach the evidence", () => {
    const envSecret = rand(32);
    const hardcoded = `sk_live_${rand(24)}`;
    const root = project({
      "package.json": JSON.stringify({ name: "leaky", dependencies: { stripe: "1.0.0" } }),
      ".env": `SESSION_SECRET=${envSecret}\n`,
      "lib/pay.ts": `import Stripe from "stripe";\nconst key = "${hardcoded}";\nexport const s = new Stripe(key);\n`,
    });
    const { evidence } = scan({ root, now: NOW });
    const text = JSON.stringify(evidence);
    expect(text).not.toContain(hardcoded);
    expect(text).not.toContain(envSecret);
    const hit = evidence.facts.find((f) => f.subject === "Hard-coded keys");
    expect(hit?.claimType).toBe("observed");
    expect(hit?.locations[0]?.file).toBe("lib/pay.ts");
    expect(() => assertNoLeaks(text, createGuard(loadEnvValues(root)), "evidence")).not.toThrow();
  });

  it("stops loudly if a secret would get into a fact", () => {
    // A project whose own name is an env secret: the final guard must refuse to write it.
    const secret = rand(32);
    const root = project({ "package.json": JSON.stringify({ name: secret }), ".env": `APP_SECRET=${secret}\n` });
    expect(() => scan({ root, now: NOW })).toThrow(/Possible secret in evidence file/);
  });

  it("never reads the network", async () => {
    // test/setup.ts replaces fetch with a function that throws; a scan must not trip it.
    const root = project({ "package.json": JSON.stringify({ name: "quiet" }) });
    expect(() => scan({ root, now: NOW })).not.toThrow();
  });
});

describe("Seaworthy findings", () => {
  it("are linked to the facts they bear on", () => {
    const root = join(ROOT, "apps", "notes-saas");
    const { evidence } = scan({
      root,
      now: NOW,
      seaworthy: { findings: [{ ruleId: "SW-D01", severity: "critical", file: "supabase/migrations/001_init.sql", line: 1 }] },
    });
    const store = evidence.facts.find((f) => f.kind === "data_store");
    expect(evidence.findings[0]?.relatedFacts).toEqual([store!.id]);
    expect(evidence.findings[0]?.id).toMatch(/^F-[0-9a-f]{8}$/);
  });

  it("rejects a malformed report", () => {
    expect(() => scan({ root: join(ROOT, "apps", "static-site"), seaworthy: { findings: [{ ruleId: "nope", severity: "high" }] } })).toThrow();
  });
});

describe("an AI SDK declared in package.json but never imported", () => {
  const ai = (files: Record<string, string>) => {
    const { evidence } = scan({ root: project(files), now: NOW });
    return {
      noneFound: evidence.facts.some((f) => f.detector === "ai-provider/none-found"),
      providers: evidence.facts.filter((f) => f.kind === "ai_provider" && f.claimType !== "not-found").map((f) => f.subject),
      question: evidence.unknowns.find((u) => u.id === "UQ-ai-sdk-declared-unused")?.question ?? null,
    };
  };
  const deps = (dependencies: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify({ name: "demo", ...extra, dependencies });

  it("asks which providers the app sends data to instead of claiming none was found", () => {
    const r = ai({ "package.json": deps({ next: "14.2.0", "groq-sdk": "^1.2.1" }), "src/llm.ts": `export const ask = (t: string) => fetch("https://example.test", { method: "POST", body: t });\n` });
    expect(r.noneFound).toBe(false);
    expect(r.providers).toEqual([]);
    expect(r.question).toBe("The project declares the package groq-sdk but no use of it was read. Which AI providers, if any, does it send data to?");
  });

  it("names every declared AI package once, in a stable order", () => {
    const r = ai({ "package.json": deps({ openai: "1", "@langchain/groq": "1", "groq-sdk": "1" }), "packages/web/package.json": deps({ openai: "1" }) });
    expect(r.noneFound).toBe(false);
    expect(r.question).toBe("The project declares the packages openai, groq-sdk and @langchain/groq but no use of them was read. Which AI providers, if any, does it send data to?");
  });

  it("counts a devDependency as declared, the same way the provider detectors do", () => {
    const r = ai({ "package.json": JSON.stringify({ name: "demo", devDependencies: { "@anthropic-ai/sdk": "1" } }) });
    expect(r.noneFound).toBe(false);
    expect(r.question).toMatch(/declares the package @anthropic-ai\/sdk but/);
  });

  it("counts an optional dependency as declared even without a product import", () => {
    const r = ai({ "package.json": deps({ next: "14" }, { optionalDependencies: { openai: "1" } }), "src/index.ts": "export const x = 1;" });
    expect(r.noneFound).toBe(false);
    expect(r.providers).toEqual([]);
    expect(r.question).toMatch(/declares the package openai but/);
  });

  it("uses optional dependencies for provider detection when imported", () => {
    const r = ai({ "package.json": deps({}, { optionalDependencies: { openai: "1" } }), "src/index.ts": 'import OpenAI from "openai"; export const client = new OpenAI();' });
    expect(r.noneFound).toBe(false);
    expect(r.providers).toEqual(["OpenAI"]);
    expect(r.question).toBeNull();
  });

  it("does not treat overrides, resolutions, or fixture-only optional dependencies as product declarations", () => {
    const r = ai({ "package.json": deps({}, { overrides: { openai: "1" }, resolutions: { "groq-sdk": "1" } }), "fixtures/demo/package.json": deps({}, { optionalDependencies: { "@anthropic-ai/sdk": "1" } }) });
    expect(r.noneFound).toBe(true);
    expect(r.question).toBeNull();
  });

  it("asks when the SDK is imported only in a test file", () => {
    const r = ai({ "package.json": deps({ openai: "1" }), "test/ai.test.ts": `import OpenAI from "openai";\nexport const c = new OpenAI();\n` });
    expect(r.providers).toEqual([]);
    expect(r.question).toMatch(/declares the package openai but/);
  });

  it("raises no question and reports the provider when the SDK is imported", () => {
    const r = ai({ "package.json": deps({ "groq-sdk": "1", openai: "1" }), "src/ai.ts": `import Groq from "groq-sdk";\nexport const g = new Groq();\n` });
    expect(r.providers).toEqual(["Groq"]);
    expect(r.noneFound).toBe(false);
    expect(r.question).toBeNull();
  });

  it("still says none was found when an AI package is only named in a comment, a string or other package.json text", () => {
    const r = ai({
      "package.json": deps({ next: "14.2.0" }, { description: "We removed openai and groq-sdk.", scripts: { note: "echo @anthropic-ai/sdk" }, keywords: ["openai"] }),
      "src/options.ts": `// import OpenAI from "openai";\nexport const NOTE = "Install groq-sdk if needed";\nexport const DEP = { "@anthropic-ai/sdk": "1" };\n`,
    });
    expect(r.noneFound).toBe(true);
    expect(r.question).toBeNull();
  });

  it("still says none was found for packages that only start with an AI package's name", () => {
    const r = ai({ "package.json": deps({ "openai-edge": "1", "@langchain/groq-extra": "1", "aide": "1" }) });
    expect(r.noneFound).toBe(true);
    expect(r.question).toBeNull();
  });

  it("doesn't count a package.json inside tests or fixtures as the product's own", () => {
    const r = ai({
      "package.json": deps({ next: "14.2.0" }),
      "fixtures/apps/chat/package.json": deps({ openai: "1" }),
      "test/fixtures/bot/package.json": deps({ "groq-sdk": "1" }),
      "e2e/package.json": deps({ "@anthropic-ai/sdk": "1" }),
    });
    expect(r.noneFound).toBe(true);
    expect(r.question).toBeNull();
  });

  it("counts a package.json in a workspace package as the product's own", () => {
    const r = ai({ "package.json": deps({}), "packages/api/package.json": deps({ "@anthropic-ai/sdk": "1" }) });
    expect(r.noneFound).toBe(false);
    expect(r.question).toMatch(/declares the package @anthropic-ai\/sdk but/);
  });

  it("names the Vercel AI SDK's package plainly, so a short name still reads as a package", () => {
    const r = ai({ "package.json": deps({ ai: "4.0.0", next: "14.2.0" }) });
    expect(r.noneFound).toBe(false);
    expect(r.question).toBe("The project declares the package ai but no use of it was read. Which AI providers, if any, does it send data to?");
  });

  it("leaves Python projects as they were: requirement files are not read for this", () => {
    const r = ai({ "requirements.txt": "openai==1.0.0\nfastapi\n", "app/main.py": "import os\n" });
    expect(r.noneFound).toBe(true);
    expect(r.question).toBeNull();
  });

  it("asks alongside the unread-code question when most of the project isn't read", () => {
    const go = Object.fromEntries([1, 2, 3].map((i) => [`svc/f${i}.go`, "package main\n"]));
    const { evidence } = scan({ root: project({ "package.json": deps({ openai: "1" }), ...go }), now: NOW });
    expect(evidence.unknowns.map((u) => u.id).sort()).toEqual(["UQ-ai-sdk-declared-unused", "UQ-unanalysed-code"]);
  });
});

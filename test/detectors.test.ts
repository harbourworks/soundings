import { describe, expect, it } from "vitest";
import { cleanupProjects, evidenceOf, factsOf, pkg, rand } from "./helpers.js";
import { AI_PROVIDERS } from "../src/scanner/detectors/ai.js";

cleanupProjects();

/**
 * Every detector has a case it must flag and a decoy it must not.
 * Decoys are the tempting near-misses: comments, strings, test files, public-by-design values.
 */

describe("AI providers", () => {
  const cases: Array<[string, string, string]> = [
    ["openai", "OpenAI", `import OpenAI from "openai";\nexport const c = new OpenAI();\n`],
    ["@anthropic-ai/sdk", "Anthropic", `import Anthropic from "@anthropic-ai/sdk";\nexport const c = new Anthropic();\n`],
    ["@google/generative-ai", "Google AI", `import { GoogleGenerativeAI } from "@google/generative-ai";\nexport const c = new GoogleGenerativeAI("x");\n`],
    ["ai", "Vercel AI SDK", `import { generateText } from "ai";\nexport const t = generateText;\n`],
    ["@mistralai/mistralai", "Mistral", `import { Mistral } from "@mistralai/mistralai";\nexport const c = new Mistral();\n`],
    ["@ai-sdk/mistral", "Mistral", `import { mistral } from "@ai-sdk/mistral";\nexport const m = mistral("mistral-small-latest");\n`],
    ["cohere-ai", "Cohere", `import { CohereClientV2 } from "cohere-ai";\nexport const c = new CohereClientV2();\n`],
    ["@ai-sdk/cohere", "Cohere", `import { cohere } from "@ai-sdk/cohere";\nexport const m = cohere("command-r");\n`],
    ["groq-sdk", "Groq", `import Groq from "groq-sdk";\nexport const c = new Groq();\n`],
    ["@ai-sdk/groq", "Groq", `import { groq } from "@ai-sdk/groq";\nexport const m = groq("llama-3.1-8b-instant");\n`],
    ["@aws-sdk/client-bedrock-runtime", "AWS Bedrock", `import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";\nexport const c = new BedrockRuntimeClient({});\n`],
    ["@ai-sdk/amazon-bedrock", "AWS Bedrock", `import { bedrock } from "@ai-sdk/amazon-bedrock";\nexport const m = bedrock("amazon.nova-micro-v1:0");\n`],
    ["ollama", "Ollama", `import ollama from "ollama";\nexport const c = ollama;\n`],
    ["ollama", "Ollama", `import { Ollama } from "ollama/browser";\nexport const c = new Ollama({ host: "http://127.0.0.1:11434" });\n`],
    ["@openrouter/sdk", "OpenRouter", `import { OpenRouter } from "@openrouter/sdk";\nexport const c = new OpenRouter();\n`],
    ["@openrouter/ai-sdk-provider", "OpenRouter", `import { createOpenRouter } from "@openrouter/ai-sdk-provider";\nexport const p = createOpenRouter({});\n`],
  ];
  for (const [dep, subject, code] of cases) {
    it(`flags ${subject} when ${dep} is imported (${code.split("\n")[0]})`, () => {
      expect(factsOf({ "package.json": pkg([dep]), "src/ai.ts": code })).toContain(`ai_provider|${subject}|${subjectId(subject)}`);
    });
    it(`ignores ${subject} (${dep}) named only in a comment, a string or a test (${code.split("\n")[0]})`, () => {
      const files = {
        "package.json": pkg([dep]),
        "src/ai.ts": `// import X from "${dep}"\nexport const note = "we looked at ${dep}";\n`,
        "src/ai.test.ts": code,
        "test/other.ts": code,
      };
      expect(factsOf(files).filter((f) => f.startsWith("ai_provider"))).toEqual([]);
    });
  }

  it("reports the named provider, not the Vercel SDK, when a file uses both", () => {
    const f = factsOf({
      "package.json": pkg(["ai", "@ai-sdk/openai"]),
      "src/ai.ts": `import { generateText } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport const a = [generateText, openai];\n`,
    });
    expect(f.filter((x) => x.startsWith("ai_provider"))).toEqual(["ai_provider|OpenAI|ai-provider/openai-sdk"]);
  });

  it.each([
    ["@mistralai/mistralai", "Mistral", "ai-provider/mistral-sdk"],
    ["@ai-sdk/cohere", "Cohere", "ai-provider/cohere-sdk"],
    ["@ai-sdk/groq", "Groq", "ai-provider/groq-sdk"],
    ["@ai-sdk/amazon-bedrock", "AWS Bedrock", "ai-provider/bedrock-sdk"],
  ])("reports %s, not the Vercel SDK, when a file uses both", (dep, subject, id) => {
    const f = factsOf({
      "package.json": pkg(["ai", dep]),
      "src/ai.ts": `import { generateText } from "ai";\nimport * as p from "${dep}";\nexport const a = [generateText, p];\n`,
    });
    expect(f.filter((x) => x.startsWith("ai_provider"))).toEqual([`ai_provider|${subject}|${id}`]);
  });

  it("places a new provider's fact at its import line", () => {
    const e = evidenceOf({
      "package.json": pkg(["groq-sdk"]),
      "src/ai.ts": `// Groq is used for quick labels.\nconst LABELS = ["a", "b"];\nimport Groq from "groq-sdk";\nexport const c = new Groq();\nexport { LABELS };\n`,
    });
    const f = e.facts.find((x) => x.detector === "ai-provider/groq-sdk");
    expect(f?.locations).toEqual([{ file: "src/ai.ts", line: 3 }]);
    expect(f?.attributes.sdk).toBe("groq-sdk");
  });

  it("does not report a decoy file that names groq-sdk and @mistralai/mistralai only in a comment and a string", () => {
    const f = factsOf({
      "package.json": pkg(["groq-sdk", "@mistralai/mistralai"]),
      "src/options.ts": `// import Groq from "groq-sdk";\n/* import { Mistral } from "@mistralai/mistralai"; */\nexport const CANDIDATES = ["groq-sdk", "@mistralai/mistralai"];\nexport const note = 'require("groq-sdk")';\n`,
    });
    expect(f.filter((x) => x.startsWith("ai_provider") || x.startsWith("data_flow"))).toEqual([]);
  });

  it("says whether the SDK is used in the browser", () => {
    const e = evidenceOf({
      "package.json": pkg(["openai"]),
      "components/Chat.tsx": `"use client";\nimport OpenAI from "openai";\nexport const c = new OpenAI();\n`,
    });
    expect(e.facts.find((f) => f.kind === "ai_provider")?.attributes.runsOn).toBe("browser");
    expect(e.facts.some((f) => f.kind === "client_side_exposure" && f.detector === "client-exposure/ai-sdk-in-browser")).toBe(true);
  });

  it("does not call a server-side SDK use a browser exposure", () => {
    const e = evidenceOf({ "package.json": pkg(["openai"]), "app/api/x/route.ts": `import OpenAI from "openai";\nexport const c = new OpenAI();\n` });
    expect(e.facts.some((f) => f.kind === "client_side_exposure" && f.claimType === "observed")).toBe(false);
  });

  describe("claim wording", () => {
    /** [subject, claim] of every AI provider fact and AI-SDK-in-browser fact, sorted by claim. */
    const claimsOf = (files: Record<string, string>) =>
      evidenceOf(files)
        .facts.filter((f) => f.kind === "ai_provider" || f.detector === "client-exposure/ai-sdk-in-browser")
        .map((f) => [f.subject, f.claim])
        .sort((a, b) => a[1]!.localeCompare(b[1]!));

    it("names the Vercel AI SDK once, not as the Vercel AI SDK SDK", () => {
      const e = evidenceOf({
        "package.json": pkg(["ai", "express"]),
        "src/a.ts": `import { generateText } from "ai";\nexport const f = (p: string) => generateText({ model: "x" as never, prompt: p });\n`,
      });
      expect(e.facts.find((f) => f.detector === "ai-provider/vercel-ai-sdk")?.claim).toBe("The app uses the Vercel AI SDK from server code.");
    });

    it("names the Vercel AI SDK once in browser, unclear-location and browser-exposure claims", () => {
      expect(
        claimsOf({
          "package.json": pkg(["ai", "react"]),
          "components/Chat.tsx": `"use client";\nimport { generateText } from "ai";\nexport const t = generateText;\n`,
          "components/Panel.tsx": `import { generateText } from "ai";\nexport const t = generateText;\n`,
        }),
      ).toEqual([
        // The subject keeps its old wording: the fact ID is built from it, and this fix doesn't change IDs.
        ["Vercel AI SDK SDK in browser code", "A browser component imports the Vercel AI SDK, which suggests a provider key may reach the browser."],
        ["Vercel AI SDK", "The app uses the Vercel AI SDK."],
        ["Vercel AI SDK", "The browser code imports the Vercel AI SDK."],
      ]);
    });

    it("keeps the other providers' claims as they were", () => {
      expect(claimsOf({ "package.json": pkg(["openai"]), "src/ai.ts": `import OpenAI from "openai";\nexport const c = new OpenAI();\n` })).toEqual([
        ["OpenAI", "The app uses the OpenAI SDK from server code."],
      ]);
      expect(claimsOf({ "package.json": pkg(["@anthropic-ai/sdk", "react"]), "components/Chat.tsx": `"use client";\nimport Anthropic from "@anthropic-ai/sdk";\nexport const c = new Anthropic();\n` })).toEqual([
        ["Anthropic SDK in browser code", "A browser component imports the Anthropic SDK, which suggests a provider key may reach the browser."],
        ["Anthropic", "The browser code imports the Anthropic SDK."],
      ]);
      expect(claimsOf({ "package.json": pkg(["ollama", "react"]), "components/Chat.tsx": `"use client";\nimport ollama from "ollama";\nexport const c = ollama;\n` })).toEqual([
        ["Ollama SDK in browser code", "A browser component imports the Ollama SDK, which suggests a provider key may reach the browser."],
        ["Ollama", "The browser code imports the Ollama client library. The scan doesn't read where the Ollama server it talks to runs: it can be this machine or another one."],
      ]);
    });

    it.each(AI_PROVIDERS.filter((p) => p.packages.length > 0).map((p) => [p.subject, p.packages[0]!]))(
      "never repeats a word or leaves a double space in a %s claim",
      (_subject, dep) => {
        for (const [file, code] of [
          ["src/server.ts", `import * as p from "${dep}";\nexport const c = p;\n`],
          ["components/Chat.tsx", `"use client";\nimport * as p from "${dep}";\nexport const c = p;\n`],
          ["components/Panel.tsx", `import * as p from "${dep}";\nexport const c = p;\n`],
        ]) {
          const claims = claimsOf({ "package.json": pkg([dep, "react"]), [file!]: code! }).map((c) => c[1]!);
          expect(claims.length).toBeGreaterThan(0);
          for (const claim of claims) {
            expect(claim).not.toMatch(/\b(\w+) \1\b/i);
            expect(claim).not.toMatch(/ {2}| [.,]/);
          }
        }
      },
    );
  });
});

describe("LangChain.js provider packages", () => {
  const cases: Array<[string, string, string]> = [
    ["@langchain/openai", "OpenAI", "ChatOpenAI"],
    ["@langchain/anthropic", "Anthropic", "ChatAnthropic"],
    ["@langchain/google-genai", "Google AI", "ChatGoogleGenerativeAI"],
    ["@langchain/mistralai", "Mistral", "ChatMistralAI"],
    ["@langchain/cohere", "Cohere", "ChatCohere"],
    ["@langchain/groq", "Groq", "ChatGroq"],
    ["@langchain/aws", "AWS Bedrock", "ChatBedrockConverse"],
  ];
  it.each(cases)("reports %s as %s at its import line", (dep, subject, cls) => {
    const e = evidenceOf({ "package.json": pkg([dep]), "src/ai.ts": `// the model\nimport { ${cls} } from "${dep}";\nexport const model = new ${cls}({});\n` });
    const f = e.facts.filter((x) => x.kind === "ai_provider");
    expect(f.map((x) => `${x.subject}|${x.detector}`)).toEqual([`${subject}|${subjectId(subject)}`]);
    expect(f[0]?.locations).toEqual([{ file: "src/ai.ts", line: 2 }]);
    expect(f[0]?.attributes.sdk).toBe(dep);
  });

  it("reports nothing for a LangChain package named in a comment, a string or a test file", () => {
    const code = `import { ChatGroq } from "@langchain/groq";\nexport const m = new ChatGroq({});\n`;
    const f = factsOf({
      "package.json": pkg(["@langchain/groq", "@langchain/openai"]),
      "src/options.ts": `// we dropped @langchain/openai\n/* import { ChatGroq } from "@langchain/groq"; */\nexport const CANDIDATES = ["@langchain/groq", "@langchain/openai"];\nexport const note = 'require("@langchain/groq")';\n`,
      "src/ai.test.ts": code,
      "test/model.ts": code,
    });
    expect(f.filter((x) => x.startsWith("ai_provider|") && !x.includes("none-found"))).toEqual([]);
    expect(f.filter((x) => x.startsWith("data_flow"))).toEqual([]);
  });

  it("reports nothing for LangChain imports that name no provider", () => {
    const f = factsOf({
      "package.json": pkg(["@langchain/core", "langchain", "@langchain/community"]),
      "src/chain.ts": `import { RunnableSequence } from "@langchain/core/runnables";\nimport { PromptTemplate } from "@langchain/core/prompts";\nimport { loadSummarizationChain } from "langchain/chains";\nimport { Chroma } from "@langchain/community/vectorstores/chroma";\nexport const parts = [RunnableSequence, PromptTemplate, loadSummarizationChain, Chroma];\n`,
    });
    expect(f.filter((x) => (x.startsWith("ai_provider|") && !x.includes("none-found")) || x.startsWith("data_flow"))).toEqual([]);
  });

  it("does not mistake packages whose names only start with a LangChain provider's", () => {
    const f = factsOf({ "package.json": pkg(["@langchain/groq-extra"]), "src/a.ts": `import { x } from "@langchain/groq-extra";\nexport const z = x;\n` });
    expect(f.filter((x) => x.startsWith("ai_provider|") && !x.includes("none-found"))).toEqual([]);
  });

  const flowOf = (dep: string, code: string) =>
    evidenceOf({ "package.json": pkg([dep]), "src/ai.ts": code })
      .facts.filter((f) => f.kind === "data_flow")
      .map((f) => `${f.subject}|${f.confidence}|${f.locations?.[0]?.line}`);

  it("traces request text into invoke and stream on a model built in the same file", () => {
    const code = `import { ChatGroq } from "@langchain/groq";\nconst model = new ChatGroq({ model: "llama-3.3-70b-versatile" });\nexport async function POST(req: Request) {\n  const { text } = await req.json();\n  return Response.json(await model.invoke(\`Summarise: \${text}\`));\n}\n`;
    expect(flowOf("@langchain/groq", code)).toEqual(["Groq|high|5"]);
    expect(flowOf("@langchain/groq", code.replace("model.invoke(", "model.stream("))).toEqual(["Groq|high|5"]);
  });

  it("traces message arrays, a renamed import and a model built inside the function", () => {
    const tuples = `import { ChatAnthropic } from "@langchain/anthropic";\nconst llm = new ChatAnthropic({});\nexport function ask(question: string) {\n  return llm.invoke([["system", "Be brief."], ["human", question]]);\n}\n`;
    expect(flowOf("@langchain/anthropic", tuples)).toEqual(["Anthropic|high|4"]);
    const renamed = `import { ChatOpenAI as Chat } from "@langchain/openai";\nimport { HumanMessage } from "@langchain/core/messages";\nexport async function ask(note: string) {\n  const chat = new Chat({ model: "gpt-4o-mini" });\n  return chat.invoke([new HumanMessage(note)]);\n}\n`;
    expect(flowOf("@langchain/openai", renamed)).toEqual(["OpenAI|high|5"]);
    const unclear = `import { ChatMistralAI } from "@langchain/mistralai";\nimport { load } from "./notes";\nconst m = new ChatMistralAI({});\nconst note = load();\nexport const r = m.invoke(note);\n`;
    expect(flowOf("@langchain/mistralai", unclear)).toEqual(["Mistral|medium|5"]);
    const property = `import { ChatCohere } from "@langchain/cohere";\nconst model = new ChatCohere({});\nexport async function POST(req: Request) {\n  const body = await req.json();\n  return model.invoke(body.text);\n}\n`;
    expect(flowOf("@langchain/cohere", property)).toEqual(["Cohere|high|5"]);
  });

  it("does not trace invoke or stream that can't be tied to a provider's model built in the file", () => {
    // A fixed prompt.
    expect(flowOf("@langchain/groq", `import { ChatGroq } from "@langchain/groq";\nconst model = new ChatGroq({});\nexport const r = model.invoke("Say hello.");\n`)).toEqual([]);
    // A chain built from a generic LangChain runnable.
    expect(flowOf("@langchain/openai", `import { ChatOpenAI } from "@langchain/openai";\nimport { PromptTemplate } from "@langchain/core/prompts";\nconst prompt = PromptTemplate.fromTemplate("{topic}");\nexport function ask(topic: string) {\n  return prompt.pipe(new ChatOpenAI({})).invoke({ topic });\n}\n`)).toEqual([]);
    // invoke on something else in a file that imports a LangChain provider.
    expect(flowOf("@langchain/openai", `import { ChatOpenAI } from "@langchain/openai";\nimport { ipcRenderer } from "electron";\nexport const m = new ChatOpenAI({});\nexport function send(text: string) {\n  return ipcRenderer.invoke(text);\n}\n`)).toEqual([]);
    // A class of the same name from the project's own module.
    expect(flowOf("@langchain/groq", `import { ChatGroq } from "./fake";\nimport "@langchain/groq";\nconst model = new ChatGroq({});\nexport function ask(text: string) {\n  return model.invoke(text);\n}\n`)).toEqual([]);
    // The model's name is re-bound before the call.
    expect(flowOf("@langchain/groq", `import { ChatGroq } from "@langchain/groq";\nconst model = new ChatGroq({});\nexport function ask(model: { invoke(t: string): void }, text: string) {\n  return model.invoke(text);\n}\n`)).toEqual([]);
    // The model's variable is assigned something else.
    expect(flowOf("@langchain/openai", `import { ChatOpenAI } from "@langchain/openai";\nlet model = new ChatOpenAI({});\nexport function swap(other: { invoke(t: string): unknown }, text: string) {\n  model = other as never;\n  return model.invoke(text);\n}\n`)).toEqual([]);
    // invoke on a groq-sdk client is not a LangChain model.
    expect(flowOf("groq-sdk", `import Groq from "groq-sdk";\nconst g = new Groq();\nexport function ask(text: string) {\n  return g.invoke(text);\n}\n`)).toEqual([]);
  });
});

function subjectId(subject: string): string {
  return {
    OpenAI: "ai-provider/openai-sdk",
    Anthropic: "ai-provider/anthropic-sdk",
    "Google AI": "ai-provider/google-sdk",
    "Vercel AI SDK": "ai-provider/vercel-ai-sdk",
    Mistral: "ai-provider/mistral-sdk",
    Cohere: "ai-provider/cohere-sdk",
    Groq: "ai-provider/groq-sdk",
    "AWS Bedrock": "ai-provider/bedrock-sdk",
    Ollama: "ai-provider/ollama-sdk",
    OpenRouter: "ai-provider/openrouter",
  }[subject]!;
}

describe("data flow to the newer AI providers", () => {
  const flowOf = (dep: string, code: string) => {
    const facts = evidenceOf({ "package.json": pkg([dep]), "src/ai.ts": code }).facts.filter((f) => f.kind === "data_flow");
    return facts.map((f) => `${f.subject}|${f.confidence}|${f.locations?.[0]?.line}`);
  };

  it("flags request text sent through Mistral's chat.complete and chat.stream", () => {
    const head = `import { Mistral } from "@mistralai/mistralai";\nconst client = new Mistral({ apiKey: process.env.MISTRAL_API_KEY });\n`;
    expect(flowOf("@mistralai/mistralai", `${head}export function ask(text: string) {\n  return client.chat.complete({ model: "mistral-small-latest", messages: [{ role: "user", content: text }] });\n}\n`)).toEqual(["Mistral|high|4"]);
    expect(flowOf("@mistralai/mistralai", `${head}export function ask(text: string) {\n  return client.chat.stream({ model: "m", messages: [{ role: "user", content: text }] });\n}\n`)).toEqual(["Mistral|high|4"]);
  });

  it("flags request text sent through Cohere's chat", () => {
    const code = `import { CohereClientV2 } from "cohere-ai";\nconst cohere = new CohereClientV2({});\nexport async function POST(req: Request) {\n  const body = await req.json();\n  return cohere.chat({ model: "command-r", messages: [{ role: "user", content: body.text }] });\n}\n`;
    expect(flowOf("cohere-ai", code)).toEqual(["Cohere|high|5"]);
  });

  it("flags request text sent through Groq's OpenAI-shaped client", () => {
    const code = `import Groq from "groq-sdk";\nconst groq = new Groq();\nexport function label(ticket: string) {\n  return groq.chat.completions.create({ model: "llama-3.1-8b-instant", messages: [{ role: "user", content: ticket }] });\n}\n`;
    expect(flowOf("groq-sdk", code)).toEqual(["Groq|high|4"]);
  });

  it("flags request text sent to Bedrock in a ConverseCommand, and through the AI SDK provider", () => {
    const code = `import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";\nconst client = new BedrockRuntimeClient({ region: "eu-west-2" });\nexport function ask(question: string) {\n  return client.send(new ConverseCommand({ modelId: "amazon.nova-micro-v1:0", messages: [{ role: "user", content: [{ text: question }] }] }));\n}\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", code)).toEqual(["AWS Bedrock|high|4"]);
    const viaAiSdk = `import { generateText } from "ai";\nimport { bedrock } from "@ai-sdk/amazon-bedrock";\nexport function ask(question: string) {\n  return generateText({ model: bedrock("amazon.nova-micro-v1:0"), prompt: question });\n}\n`;
    expect(flowOf("@ai-sdk/amazon-bedrock", viaAiSdk)).toEqual(["AWS Bedrock|high|4"]);
  });

  it("ignores a fixed prompt in the new call shapes", () => {
    const mistral = `import { Mistral } from "@mistralai/mistralai";\nconst client = new Mistral();\nexport const r = client.chat.complete({ model: "m", messages: [{ role: "user", content: "Say hello." }] });\n`;
    expect(flowOf("@mistralai/mistralai", mistral)).toEqual([]);
    const bedrock = `import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";\nexport const c = new ConverseCommand({ modelId: "m", messages: [{ role: "user", content: [{ text: "Say hello." }] }] });\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", bedrock)).toEqual([]);
  });

  it("reads Cohere's bare chat call and Bedrock's command only in files that import those SDKs", () => {
    const openaiChat = `import OpenAI from "openai";\nconst bot = new OpenAI();\nexport function ask(text: string) {\n  return bot.chat({ messages: [{ role: "user", content: text }] });\n}\n`;
    expect(flowOf("openai", openaiChat)).toEqual([]);
    const openaiCommand = `import OpenAI from "openai";\nimport { ConverseCommand } from "./local";\nexport const o = new OpenAI();\nexport function ask(text: string) {\n  return new ConverseCommand({ messages: [{ role: "user", content: text }] });\n}\n`;
    expect(flowOf("openai", openaiCommand)).toEqual([]);
  });

  it("reads a Bedrock stream command through a namespace import, at medium when the source is unclear", () => {
    const code = `import * as br from "@aws-sdk/client-bedrock-runtime";\nimport { load } from "./x";\nconst note = load();\nexport const cmd = new br.ConverseStreamCommand({ modelId: "m", messages: [{ role: "user", content: [{ text: note }] }] });\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", code)).toEqual(["AWS Bedrock|medium|4"]);
  });

  it("does not mistake packages whose names only start with a provider's for that provider", () => {
    const f = factsOf({ "package.json": pkg(["groq-sdk-extra", "cohere-ai-tools"]), "src/a.ts": `import x from "groq-sdk-extra";\nimport y from "cohere-ai-tools";\nexport const z = [x, y];\n` });
    expect(f.filter((x) => x.startsWith("ai_provider"))).toEqual([]);
  });

  it("traces a prompt through an aliased AI SDK call and an aliased Bedrock command", () => {
    const gt = `import { generateText as gt } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport function ask(question: string) {\n  return gt({ model: openai("gpt-4o"), prompt: question });\n}\n`;
    expect(flowOf("@ai-sdk/openai", gt)).toEqual(["OpenAI|high|4"]);
    const conv = `import { BedrockRuntimeClient, ConverseCommand as Conv } from "@aws-sdk/client-bedrock-runtime";\nconst client = new BedrockRuntimeClient({});\nexport function ask(note: string) {\n  return client.send(new Conv({ modelId: "m", messages: [{ role: "user", content: [{ text: note }] }] }));\n}\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", conv)).toEqual(["AWS Bedrock|high|4"]);
  });

  it("traces other aliased shapes: a stream call, a quoted import name, and a mixed import list", () => {
    const st = `import { streamText as st, generateText } from "ai";\nimport { anthropic } from "@ai-sdk/anthropic";\nexport const g = generateText;\nexport function ask(q: string) {\n  return st({ model: anthropic("m"), messages: [{ role: "user", content: q }] });\n}\n`;
    expect(flowOf("@ai-sdk/anthropic", st)).toEqual(["Anthropic|high|5"]);
    const quoted = `import { "generateText" as gen } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport function ask(q: string) {\n  return gen({ model: openai("m"), prompt: q });\n}\n`;
    expect(flowOf("@ai-sdk/openai", quoted)).toEqual(["OpenAI|high|4"]);
    const streamCmd = `import { ConverseStreamCommand as Stream } from "@aws-sdk/client-bedrock-runtime";\nimport { load } from "./x";\nconst note = load();\nexport const cmd = new Stream({ modelId: "m", messages: [{ role: "user", content: [{ text: note }] }] });\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", streamCmd)).toEqual(["AWS Bedrock|medium|4"]);
  });

  it("does not take a local gt or Conv, or one imported from elsewhere, for an aliased SDK name", () => {
    const localGt = `import { generateText } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport const g = generateText;\nfunction gt(x: unknown) { return x; }\nexport function ask(q: string) {\n  return gt({ model: openai("m"), prompt: q });\n}\n`;
    expect(flowOf("@ai-sdk/openai", localGt)).toEqual([]);
    const localConv = `import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";\nexport const c = new BedrockRuntimeClient({});\nclass Conv { constructor(readonly x: unknown) {} }\nexport function ask(t: string) {\n  return new Conv({ messages: [{ role: "user", content: [{ text: t }] }] });\n}\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", localConv)).toEqual([]);
    const elsewhere = `import { generateText as gt } from "./my-ai";\nimport { openai } from "@ai-sdk/openai";\nimport { ConverseCommand as Conv } from "./commands";\nimport { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";\nexport const c = new BedrockRuntimeClient({});\nexport function ask(q: string) {\n  return [gt({ model: openai("m"), prompt: q }), new Conv({ messages: [{ role: "user", content: [{ text: q }] }] })];\n}\n`;
    expect(evidenceOf({ "package.json": pkg(["@ai-sdk/openai", "@aws-sdk/client-bedrock-runtime"]), "src/ai.ts": elsewhere }).facts.filter((f) => f.kind === "data_flow")).toEqual([]);
  });

  it("does not take an un-aliased generateText or ConverseCommand for the SDK's unless it is imported from the SDK (#42)", () => {
    const deps = pkg(["@ai-sdk/openai", "@aws-sdk/client-bedrock-runtime"]);
    const flows = (files: Record<string, string>) => evidenceOf({ "package.json": deps, ...files }).facts.filter((f) => f.kind === "data_flow");
    // The issue's reproduction: a local generateText, and a ConverseCommand imported from a project file.
    const local = `import { openai } from "@ai-sdk/openai";\nimport { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";\nimport { ConverseCommand } from "./commands";\nexport const client = new BedrockRuntimeClient({});\nfunction generateText(opts: { model: unknown; prompt: string }) { return opts; }\nexport function ask(question: string) {\n  return [\n    generateText({ model: openai("gpt-4o"), prompt: question }), new ConverseCommand({ messages: [{ role: "user", content: [{ text: question }] }] }),\n  ];\n}\n`;
    const commands = `export class ConverseCommand { constructor(readonly input: unknown) {} }\n`;
    expect(flows({ "src/local.ts": local, "src/commands.ts": commands })).toEqual([]);
    // #43: an exported local generateText in a file that imports a provider.
    const own = `import { openai } from "@ai-sdk/openai";\nexport const model = openai("gpt-4o");\nexport function generateText(opts: { prompt: string }) {\n  return opts.prompt.toUpperCase();\n}\nexport function ask(question: string) {\n  return generateText({ prompt: question });\n}\n`;
    expect(flowOf("@ai-sdk/openai", own)).toEqual([]);
    // Each name defined locally on its own, as a const and as a class.
    expect(flowOf("@ai-sdk/openai", `import { openai } from "@ai-sdk/openai";\nexport const m = openai("m");\nconst streamText = (x: unknown) => x;\nexport const ask = (q: string) => streamText({ prompt: q });\n`)).toEqual([]);
    expect(flowOf("@aws-sdk/client-bedrock-runtime", `import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";\nexport const c = new BedrockRuntimeClient({});\nclass ConverseCommand { constructor(readonly x: unknown) {} }\nexport const ask = (t: string) => new ConverseCommand({ messages: [{ role: "user", content: [{ text: t }] }] });\n`)).toEqual([]);
    // Imported un-aliased from a project module, or not imported at all.
    expect(flowOf("@ai-sdk/openai", `import { openai } from "@ai-sdk/openai";\nimport { generateText, embed } from "./my-ai";\nexport const m = openai("m");\nexport const ask = (q: string) => [generateText({ prompt: q }), embed({ input: q })];\n`)).toEqual([]);
    expect(flowOf("@ai-sdk/openai", `import { openai } from "@ai-sdk/openai";\nexport const m = openai("m");\ndeclare const generateObject: (x: unknown) => unknown;\nexport const ask = (q: string) => generateObject({ prompt: q });\n`)).toEqual([]);
    expect(flowOf("@ai-sdk/openai", `const { openai } = require("@ai-sdk/openai");\nconst { generateText } = require("./my-ai");\nexports.m = openai("m");\nexports.ask = (q) => generateText({ prompt: q });\n`)).toEqual([]);
    // Imported from the SDK, then re-bound by the function around the call.
    expect(flowOf("@ai-sdk/openai", `import { generateText } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport const m = openai("m");\nexport function ask(q: string) {\n  const generateText = (x: unknown) => x;\n  return generateText({ prompt: q });\n}\n`)).toEqual([]);
    expect(flowOf("@aws-sdk/client-bedrock-runtime", `import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";\nexport function ask(ConverseCommand: new (x: unknown) => unknown, t: string) {\n  return new ConverseCommand({ messages: [{ role: "user", content: [{ text: t }] }] });\n}\n`)).toEqual([]);
  });

  it("still reads un-aliased generateText and ConverseCommand imported from the SDK, beside a local helper import", () => {
    const helper = `import { generateText } from "ai";\nimport { openai } from "@ai-sdk/openai";\nimport { framed } from "./prompts";\nexport function ask(question: string) {\n  return generateText({ model: openai("gpt-4o"), prompt: framed(question), system: question });\n}\n`;
    expect(flowOf("@ai-sdk/openai", helper)).toEqual(["OpenAI|high|5"]);
    const conv = `import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";\nimport { load } from "./store";\nconst client = new BedrockRuntimeClient({});\nexport function ask(note: string) {\n  return client.send(new ConverseCommand({ modelId: "m", messages: [{ role: "user", content: [{ text: note }] }], system: [{ text: load() }] }));\n}\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", conv)).toEqual(["AWS Bedrock|high|5"]);
    // Every AI SDK function, each called bare.
    for (const fn of ["generateText", "streamText", "generateObject", "streamObject", "embed", "embedMany"]) {
      const code = `import { ${fn} } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport function ask(q: string) {\n  return ${fn}({ model: openai("m"), prompt: q });\n}\n`;
      expect(flowOf("@ai-sdk/openai", code), fn).toEqual(["OpenAI|high|4"]);
    }
    // A command from the AI SDK's Bedrock package, and CommonJS destructuring from the SDK.
    expect(flowOf("@aws-sdk/client-bedrock-runtime", `import { ConverseStreamCommand } from "@aws-sdk/client-bedrock-runtime";\nexport const ask = (t: string) => new ConverseStreamCommand({ modelId: "m", messages: [{ role: "user", content: [{ text: t }] }] });\n`)).toEqual(["AWS Bedrock|high|2"]);
    const cjs = `const { generateText } = require("ai");\nconst { openai } = require("@ai-sdk/openai");\nexports.ask = function ask(question) {\n  return generateText({ model: openai("gpt-4o"), prompt: question });\n};\n`;
    expect(flowOf("@ai-sdk/openai", cjs)).toEqual(["OpenAI|high|4"]);
    const cjsConv = `const { BedrockRuntimeClient, ConverseCommand } = require("@aws-sdk/client-bedrock-runtime");\nconst client = new BedrockRuntimeClient({});\nexports.ask = (t) => client.send(new ConverseCommand({ modelId: "m", messages: [{ role: "user", content: [{ text: t }] }] }));\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", cjsConv)).toEqual(["AWS Bedrock|high|3"]);
    // Destructured from a dynamic import of the SDK, and the same from a project module (not the SDK's).
    const dyn = `import { openai } from "@ai-sdk/openai";\nexport async function ask(question: string) {\n  const { generateText } = await import("ai");\n  return generateText({ model: openai("gpt-4o"), prompt: question });\n}\n`;
    expect(flowOf("@ai-sdk/openai", dyn)).toEqual(["OpenAI|high|4"]);
    expect(flowOf("@ai-sdk/openai", dyn.replace('import("ai")', 'import("./my-ai")'))).toEqual([]);
  });

  it("does not resolve an alias where a function or block re-binds the same name", () => {
    // The gatekeeper's case: the alias is imported, then shadowed by a local const inside a function.
    const constGt = `import { generateText as gt } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport const m = openai("m");\nexport function ask(q: string) {\n  const gt = (x: unknown) => x;\n  return gt({ prompt: q });\n}\n`;
    expect(flowOf("@ai-sdk/openai", constGt)).toEqual([]);
    const classConv = `import { BedrockRuntimeClient, ConverseCommand as Conv } from "@aws-sdk/client-bedrock-runtime";\nexport const c = new BedrockRuntimeClient({});\nexport function ask(t: string) {\n  class Conv { constructor(readonly x: unknown) {} }\n  return new Conv({ messages: [{ role: "user", content: [{ text: t }] }] });\n}\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", classConv)).toEqual([]);
    const shadows: string[] = [
      // a parameter
      `export function ask(gt: (x: unknown) => unknown, q: string) {\n  return gt({ prompt: q });\n}\n`,
      // a destructured parameter of an arrow function
      `export const ask = ({ gt }: { gt: (x: unknown) => unknown }, q: string) => gt({ prompt: q });\n`,
      // a var in a nested block, hoisted to the function
      `export function ask(q: string) {\n  if (q) { var gt = (x: unknown) => x; }\n  return gt!({ prompt: q });\n}\n`,
      // a function declared in a block
      `export function ask(q: string) {\n  {\n    function gt(x: unknown) { return x; }\n    return gt({ prompt: q });\n  }\n}\n`,
      // a catch parameter
      `export function ask(q: string) {\n  try { return null; } catch (gt: any) { return gt({ prompt: q }); }\n}\n`,
      // a for-of binding
      `export function ask(q: string, fns: Array<(x: unknown) => unknown>) {\n  for (const gt of fns) gt({ prompt: q });\n}\n`,
      // a named function expression calling itself
      `export const ask = function gt(q: string): unknown {\n  return gt({ prompt: q } as never);\n};\n`,
    ];
    for (const body of shadows) {
      const code = `import { generateText as gt } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport const m = openai("m");\n${body}`;
      expect(flowOf("@ai-sdk/openai", code), body).toEqual([]);
    }
  });

  it("still resolves an alias outside the scope that re-binds it", () => {
    const code = `import { generateText as gt } from "ai";\nimport { openai } from "@ai-sdk/openai";\nexport function other() {\n  const gt = (x: unknown) => x;\n  return gt({ prompt: "fixed" });\n}\nexport function ask(q: string) {\n  return gt({ model: openai("m"), prompt: q });\n}\n`;
    expect(flowOf("@ai-sdk/openai", code)).toEqual(["OpenAI|high|8"]);
    const conv = `import { ConverseCommand as Conv } from "@aws-sdk/client-bedrock-runtime";\nexport function other(t: string) {\n  { class Conv { constructor(readonly x: unknown) {} } return new Conv(t); }\n}\nexport function ask(t: string) {\n  return new Conv({ modelId: "m", messages: [{ role: "user", content: [{ text: t }] }] });\n}\n`;
    expect(flowOf("@aws-sdk/client-bedrock-runtime", conv)).toEqual(["AWS Bedrock|high|6"]);
  });

  it("does not read an alias written only in a comment or a string", () => {
    const code = `// import { generateText as gt } from "ai";\n/* import { ConverseCommand as Conv } from "@aws-sdk/client-bedrock-runtime"; */\nimport { openai } from "@ai-sdk/openai";\nimport { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";\nimport { gt, Conv } from "./helpers";\nexport const how = 'import { generateText as gt } from "ai"';\nexport const c = new BedrockRuntimeClient({});\nexport function ask(q: string) {\n  return [gt({ model: openai("m"), prompt: q }), new Conv({ messages: [{ role: "user", content: [{ text: q }] }] })];\n}\n`;
    expect(evidenceOf({ "package.json": pkg(["@ai-sdk/openai", "@aws-sdk/client-bedrock-runtime"]), "src/ai.ts": code }).facts.filter((f) => f.kind === "data_flow")).toEqual([]);
  });

  it("does not take a local function called chat for Cohere's client method", () => {
    const code = `import { CohereClientV2 } from "cohere-ai";\nexport const c = new CohereClientV2({});\nfunction chat(x: unknown) { return x; }\nexport function ask(text: string) {\n  return chat({ messages: [{ role: "user", content: text }] });\n}\n`;
    expect(flowOf("cohere-ai", code)).toEqual([]);
  });
});

describe("data flow to AI providers", () => {
  const head = `import OpenAI from "openai";\nconst client = new OpenAI();\n`;
  const flow = (files: Record<string, string>) => evidenceOf({ "package.json": pkg(["openai"]), ...files }).facts.find((f) => f.kind === "data_flow");

  it("flags request content in a prompt as high confidence", () => {
    const f = flow({
      "route.ts": `${head}export async function POST(req: Request) {\n  const body = await req.json();\n  return client.chat.completions.create({ model: "m", messages: [{ role: "user", content: \`Summarise: \${body.text}\` }] });\n}\n`,
    });
    expect(f?.confidence).toBe("high");
  });

  it("flags a function parameter in a prompt as high confidence", () => {
    const f = flow({ "ai.ts": `${head}export function ask(question: string) {\n  return client.responses.create({ model: "m", input: question });\n}\n` });
    expect(f?.confidence).toBe("high");
  });

  it("flags content of unclear origin as medium", () => {
    const f = flow({ "ai.ts": `${head}import { loadNote } from "./notes";\nconst note = loadNote();\nexport const r = client.chat.completions.create({ model: "m", messages: [{ role: "user", content: note }] });\n` });
    expect(f?.confidence).toBe("medium");
  });

  it("ignores a prompt that is a fixed string", () => {
    const f = flow({ "ai.ts": `${head}export const r = client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "Say hello." }] });\n` });
    expect(f).toBeUndefined();
  });

  describe("structured-output and image calls", () => {
    const flowAt = (body: string) => {
      const f = flow({ "ai.ts": `${head}export function ask(userText: string) {\n  return ${body};\n}\n` });
      return f ? { subject: f.subject, confidence: f.confidence, line: f.locations[0]?.line } : undefined;
    };
    const high = { subject: "OpenAI", confidence: "high", line: 4 };

    it("flags a function parameter sent through responses.parse", () => {
      expect(flowAt(`client.responses.parse({ model: "m", input: [{ role: "user", content: userText }] })`)).toEqual(high);
    });

    it("flags a function parameter sent through chat.completions.parse", () => {
      expect(flowAt(`client.chat.completions.parse({ model: "m", messages: [{ role: "user", content: userText }] })`)).toEqual(high);
    });

    it("flags a function parameter sent through beta.chat.completions.parse", () => {
      expect(flowAt(`client.beta.chat.completions.parse({ model: "m", messages: [{ role: "user", content: userText }] })`)).toEqual(high);
    });

    it("flags a function parameter sent through images.generate", () => {
      expect(flowAt(`client.images.generate({ model: "m", prompt: userText })`)).toEqual(high);
    });

    it("flags a function parameter sent through images.edit", () => {
      expect(flowAt(`client.images.edit({ model: "m", image: "in.png", prompt: \`Make it brighter: \${userText}\` })`)).toEqual(high);
    });

    it("ignores images.generate with a fixed prompt", () => {
      expect(flowAt(`client.images.generate({ model: "m", prompt: "a cat" })`)).toBeUndefined();
    });

    it("ignores responses.parse with a fixed input", () => {
      expect(flowAt(`client.responses.parse({ model: "m", input: "Suggest a name for a notebook." })`)).toBeUndefined();
      expect(flowAt(`client.responses.parse({ model: "m", input: [{ role: "user", content: "Suggest a name." }] })`)).toBeUndefined();
    });

    it("ignores images.edit and chat.completions.parse with fixed prompts", () => {
      expect(flowAt(`client.images.edit({ model: "m", image: "in.png", prompt: "Make it brighter." })`)).toBeUndefined();
      expect(flowAt(`client.chat.completions.parse({ model: "m", messages: [{ role: "user", content: "Say hello." }] })`)).toBeUndefined();
    });

    it("does not take a parse or generate call on an unrelated object for a model call", () => {
      expect(flowAt(`[JSON.parse(userText), schema.parse(userText), images.generate(userText)]`)).toBeUndefined();
    });

    // The SDK is always called through a client (`client.images.generate`), so a bare
    // `images.generate` or `responses.parse` is the project's own object, even with a content key.
    it("does not take the project's own images module for OpenAI's images API", () => {
      const f = flow({
        "thumbs.ts": `${head}import * as images from "./image-store";\nexport async function thumb(userCaption: string) {\n  await client.responses.create({ model: "m", input: "Say hello." });\n  return images.generate({ prompt: userCaption, width: 128 });\n}\n`,
      });
      expect(f).toBeUndefined();
    });

    it("does not take a schema called responses for OpenAI's responses API", () => {
      const f = flow({
        "survey.ts": `${head}import { z } from "zod";\nconst responses = z.object({ input: z.string() });\nexport async function save(body: string) {\n  const parsed = responses.parse({ input: body });\n  await client.chat.completions.parse({ model: "m", messages: [{ role: "user", content: "Say hello." }] });\n  return parsed;\n}\n`,
      });
      expect(f).toBeUndefined();
    });

    it("still flags an image edit split over several lines on a client", () => {
      const f = flow({
        "server.ts": `${head}export function edit(req: { body: { image: string; instructions: string } }) {\n  return client\n    .images\n    .edit({ image: req.body.image, prompt: req.body.instructions });\n}\n`,
      });
      expect(f ? { confidence: f.confidence, line: f.locations[0]?.line } : undefined).toEqual({ confidence: "high", line: 4 });
    });
  });

  // #57: a generic tail (`messages.create`) counts only on a receiver, so a project object named like an SDK namespace is not a model call.
  describe("a call tail on its own, without a client", () => {
    const flows = (files: Record<string, string>, deps = ["openai"]) => evidenceOf({ "package.json": pkg(deps), ...files }).facts.filter((f) => f.kind === "data_flow");

    it("does not take a database call on a local messages object for a model call (the issue's reproduction)", () => {
      const chat = `import OpenAI from "openai";\nimport { messages } from "./db";\n\nconst client = new OpenAI();\n\nexport async function save(userText: string) {\n  await messages.create({ content: userText });\n  return client.responses.create({ model: "gpt-4o-mini", input: "Say hi." });\n}\n`;
      const db = `export const messages = {\n  create: async (row: { content: string }) => row,\n};\n`;
      expect(flows({ "src/chat.ts": chat, "src/db.ts": db })).toEqual([]);
    });

    it("does not read any bare generic tail on a local object as a model call, whatever the argument", () => {
      for (const call of [
        `messages.create({ content: userText })`,
        `messages.stream({ content: userText })`,
        `responses.create({ input: userText })`,
        `completions.create({ prompt: userText })`,
        `embeddings.create({ input: userText })`,
        `chat.complete({ messages: [{ role: "user", content: userText }] })`,
        `chat.stream({ text: userText })`,
        `generateContent({ contents: userText })`,
        `messages["create"]({ content: userText })`,
      ]) {
        const local = `import OpenAI from "openai";\nimport { messages, responses, completions, embeddings, chat, generateContent } from "./store";\nexport const client = new OpenAI();\nexport function save(userText: string) {\n  return ${call};\n}\n`;
        expect(flows({ "src/save.ts": local }), call).toEqual([]);
      }
    });

    it("does not take a local chat.completions object for OpenAI's API", () => {
      const local = `import OpenAI from "openai";\nexport const client = new OpenAI();\nconst chat = { completions: { create: (x: unknown) => x } };\nexport const save = (userText: string) => chat.completions.create({ messages: [{ role: "user", content: userText }] });\n`;
      expect(flows({ "src/save.ts": local })).toEqual([]);
    });

    it("still flags the same calls on a client", () => {
      const at = (file: string, deps: string[]) =>
        evidenceOf({ "package.json": pkg(deps), "src/ai.ts": file })
          .facts.filter((f) => f.kind === "data_flow")
          .map((f) => `${f.subject}|${f.confidence}|${f.locations.map((l) => l.line).join(",")}`);
      const anthropic = `import Anthropic from "@anthropic-ai/sdk";\nconst client = new Anthropic();\nexport function ask(userText: string) {\n  return client.messages.create({ model: "m", max_tokens: 10, messages: [{ role: "user", content: userText }] });\n}\n`;
      expect(at(anthropic, ["@anthropic-ai/sdk"])).toEqual(["Anthropic|high|4"]);
      const responses = `import OpenAI from "openai";\nconst client = new OpenAI();\nexport function ask(userText: string) {\n  return client.responses.create({ model: "m", input: userText });\n}\n`;
      expect(at(responses, ["openai"])).toEqual(["OpenAI|high|4"]);
      const completions = `import OpenAI from "openai";\nconst client = new OpenAI();\nexport function ask(userText: string) {\n  return client.chat.completions.create({ model: "m", messages: [{ role: "user", content: userText }] });\n}\n`;
      expect(at(completions, ["openai"])).toEqual(["OpenAI|high|4"]);
      const onThis = `import Anthropic from "@anthropic-ai/sdk";\nexport class Assistant {\n  private client = new Anthropic();\n  ask(userText: string) {\n    return this.client.messages.create({ model: "m", max_tokens: 10, messages: [{ role: "user", content: userText }] });\n  }\n}\n`;
      expect(at(onThis, ["@anthropic-ai/sdk"])).toEqual(["Anthropic|high|5"]);
      expect(at(responses.replace("client.responses.create(", 'client["responses"]["create"]('), ["openai"])).toEqual(["OpenAI|high|4"]);
      expect(at(anthropic.replace("const client = new Anthropic();\n", 'import { getClient } from "./client";\n').replace("return client.", "return getClient()."), ["@anthropic-ai/sdk"])).toEqual(["Anthropic|high|4"]);
    });
  });

  describe("a prompt passed positionally to Gemini's generateContent", () => {
    const gHead = `import { GoogleGenerativeAI } from "@google/generative-ai";\nconst genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY ?? "");\nconst model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });\n`;
    const flows = (files: Record<string, string>, deps = ["@google/generative-ai"]) =>
      evidenceOf({ "package.json": pkg(deps), ...files })
        .facts.filter((f) => f.kind === "data_flow")
        .map((f) => `${f.subject}|${f.confidence}|${f.locations.map((l) => `${l.file}:${l.line}`).join(",")}`);
    const callIn = (body: string, before = "") => flows({ "src/ai.ts": `${gHead}${before}export async function ask(note: string, image: { inlineData: { data: string; mimeType: string } }) {\n  return ${body};\n}\n` });

    it("flags the issue's reproduction: a template literal built from a parameter, at the call line", () => {
      const code = `import { GoogleGenerativeAI } from "@google/generative-ai";\n\nconst genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY ?? "");\n\nexport async function summarise(note: string): Promise<string> {\n  const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });\n  const result = await model.generateContent(\`Summarise this note: \${note}\`);\n  return result.response.text();\n}\n`;
      const facts = evidenceOf({ "package.json": pkg(["@google/generative-ai", "express"]), "src/summarise.ts": code }).facts.filter((f) => f.kind === "data_flow");
      expect(facts.map((f) => ({ subject: f.subject, confidence: f.confidence, claim: f.claim, locations: f.locations }))).toEqual([
        {
          subject: "Google AI",
          confidence: "high",
          claim: "Text taken from a request or function input is included in prompts sent to Google AI.",
          locations: [{ file: "src/summarise.ts", line: 7 }],
        },
      ]);
    });

    it("flags a parameter passed as the whole prompt", () => {
      expect(callIn("model.generateContent(note)")).toEqual(["Google AI|high|src/ai.ts:5"]);
    });

    it("flags generateContentStream the same way", () => {
      expect(callIn("model.generateContentStream(`Reply to: ${note}`)")).toEqual(["Google AI|high|src/ai.ts:5"]);
    });

    it("flags a prompt joined with + and an array of parts", () => {
      expect(callIn(`model.generateContent("Summarise: " + note)`)).toEqual(["Google AI|high|src/ai.ts:5"]);
      expect(callIn(`model.generateContent(["Describe this image.", image])`)).toEqual(["Google AI|high|src/ai.ts:5"]);
    });

    it("flags a request value passed positionally", () => {
      const code = `${gHead}export async function POST(req: Request) {\n  const body = await req.json();\n  return model.generateContent(\`Answer: \${body.text}\`);\n}\n`;
      expect(flows({ "app/api/ask/route.ts": code })).toEqual(["Google AI|high|app/api/ask/route.ts:6"]);
    });

    it("gives medium when the positional prompt's source isn't clear", () => {
      expect(callIn("model.generateContent(STYLE_GUIDE)", `import { STYLE_GUIDE } from "./prompts";\n`)).toEqual(["Google AI|medium|src/ai.ts:6"]);
    });

    it("ignores a fixed string, and a template with no expressions (decoys)", () => {
      expect(callIn(`model.generateContent("ping")`)).toEqual([]);
      expect(callIn("model.generateContent(`ping`)")).toEqual([]);
      expect(callIn("model.generateContentStream('Say hello.')")).toEqual([]);
      expect(callIn(`model.generateContent("Say " + "hello.")`)).toEqual([]);
    });

    it("does not read a local generateContent helper in a file that imports no provider (near-miss)", () => {
      const helper = `export function generateContent(x: string) {\n  return x.trim();\n}\nexport function tidy(note: string) {\n  return generateContent(note);\n}\nexport const page = { generateContent: (x: string) => x };\nexport const out = (note: string) => page.generateContent(note);\n`;
      expect(flows({ "src/ai.ts": `${gHead}export const ping = () => model.generateContent("ping");\n`, "src/text.ts": helper })).toEqual([]);
    });

    it("does not read generateContent(x) positionally in a file that imports another provider but not Google's SDK (near-miss)", () => {
      const seo = `import OpenAI from "openai";\nconst openai = new OpenAI();\nconst cms = { generateContent: (slug: string) => slug };\n\nexport async function tagline() {\n  const r = await openai.chat.completions.create({ model: "gpt-4o-mini", messages: [{ role: "user", content: "Write a tagline." }] });\n  return r.choices[0]?.message.content;\n}\n\nexport async function page(slug: string) {\n  return cms.generateContent(slug);\n}\n`;
      expect(flows({ "src/seo.ts": seo }, ["openai"])).toEqual([]);
      expect(flows({ "src/seo.ts": seo.replace("cms.generateContent(slug)", "cms.generateContentStream(`Page: ${slug}`)") }, ["openai"])).toEqual([]);
      // @ai-sdk/google is the Vercel AI SDK's provider, not Google's own SDK, so it does not turn the read on either.
      const vercel = `import { google } from "@ai-sdk/google";\nexport const m = google("gemini-2.5-flash");\nconst cms = { generateContent: (slug: string) => slug };\nexport const page = (slug: string) => cms.generateContent(slug);\n`;
      expect(flows({ "src/seo.ts": vercel }, ["@ai-sdk/google"])).toEqual([]);
    });

    it("reads the positional prompt with either Google SDK, also next to another provider's import", () => {
      const both = `import OpenAI from "openai";\nimport { GoogleGenAI } from "@google/genai";\nconst ai = new GoogleGenAI({});\nexport const o = new OpenAI();\nexport function ask(note: string) {\n  return ai.models.generateContentStream(note);\n}\n`;
      expect(flows({ "src/ai.ts": both }, ["openai", "@google/genai"]).sort()).toEqual(["Google AI|high|src/ai.ts:6", "OpenAI|high|src/ai.ts:6"]);
    });

    it("does not read a bare generateContent(x) call positionally, even in a file that imports the SDK", () => {
      expect(callIn("generateContent(note)", `const generateContent = (x: string) => x;\n`)).toEqual([]);
    });

    it("still reads the object form, and leaves the object form's fixed text alone", () => {
      const newSdk = `import { GoogleGenAI } from "@google/genai";\nconst ai = new GoogleGenAI({});\nexport function ask(note: string) {\n  return ai.models.generateContent({ model: "gemini-2.5-flash", contents: note });\n}\n`;
      expect(flows({ "src/ai.ts": newSdk }, ["@google/genai"])).toEqual(["Google AI|high|src/ai.ts:4"]);
      expect(flows({ "src/ai.ts": newSdk.replace("contents: note", `contents: "ping"`) }, ["@google/genai"])).toEqual([]);
    });

    // Other SDKs take an options object, so a variable there is not itself the prompt: reading it
    // positionally would report fixed options as variable content. That shape is left as it was.
    it("does not read a positional options variable for other providers' calls", () => {
      const code = `${head}const params = { model: "m", messages: [{ role: "user" as const, content: "Say hello." }] };\nexport const r = client.chat.completions.create(params);\n`;
      expect(flow({ "ai.ts": code })).toBeUndefined();
    });
  });
});

describe("third-party services", () => {
  it("flags Stripe and records how it is integrated", () => {
    const e = evidenceOf({ "package.json": pkg(["stripe"]), "pay.ts": `import Stripe from "stripe";\nconst s = new Stripe("x");\ns.checkout.sessions.create({});\n` });
    expect(e.facts.find((f) => f.subject === "Stripe")?.attributes.integration).toBe("checkout");
  });

  it("ignores a service named in a comment or a markdown file", () => {
    expect(
      factsOf({ "package.json": pkg(["stripe"]), "pay.ts": `// import Stripe from "stripe";\nexport {};\n`, "README.md": "We use Stripe.\n" }).filter((f) =>
        f.startsWith("third_party_service"),
      ),
    ).toEqual([]);
  });

  it("flags an analytics script tag in HTML", () => {
    const f = factsOf({ "index.html": `<script defer src="https://plausible.io/js/script.js"></script>` });
    expect(f).toContain("third_party_service|Plausible Analytics|third-party/plausible-analytics");
  });

  it("ignores a link to an analytics site that is not a script", () => {
    const f = factsOf({ "index.html": `<a href="https://plausible.io">Plausible</a> <p>plausible.io is great</p>` });
    expect(f.filter((x) => x.startsWith("third_party_service"))).toEqual([]);
  });

  it("flags Google Analytics loaded from a script tag, including protocol-relative URLs", () => {
    const f = factsOf({ "index.html": `<script async src="//www.googletagmanager.com/gtag/js?id=G-1"></script>` });
    expect(f).toContain("third_party_service|Google Analytics|third-party/google-analytics");
  });
});

describe("authentication", () => {
  it("flags Supabase sign-in and lists the methods", () => {
    const e = evidenceOf({
      "package.json": pkg(["@supabase/supabase-js"]),
      "auth.ts": `export const a = (s: any) => s.auth.signInWithPassword({});\nexport const b = (s: any) => s.auth.signInWithOAuth({});\n`,
    });
    expect(e.facts.find((f) => f.kind === "auth")?.attributes.methods).toEqual(["email-password", "oauth"]);
  });

  it("ignores Supabase calls that are not sign-in", () => {
    const f = factsOf({ "package.json": pkg(["@supabase/supabase-js"]), "x.ts": `export const u = (s: any) => s.auth.getUser();\nexport const q = (s: any) => s.from("auth_log").select();\n` });
    expect(f.filter((x) => x.startsWith("auth"))).toEqual([]);
  });

  it("flags JWT use, and ignores a commented import", () => {
    expect(factsOf({ "package.json": pkg(["jsonwebtoken"]), "a.ts": `import jwt from "jsonwebtoken";\nexport const v = jwt.verify;\n` })).toContain("auth|JSON Web Tokens|auth/jwt");
    expect(factsOf({ "package.json": pkg(["jsonwebtoken"]), "a.ts": `// import jwt from "jsonwebtoken";\nexport {};\n` }).filter((x) => x.startsWith("auth"))).toEqual([]);
  });
});

describe("data stores", () => {
  const sql = (body: string) => ({ "package.json": pkg(), "supabase/migrations/001.sql": body });
  const rls = (body: string) => evidenceOf(sql(body)).facts.find((f) => f.kind === "data_store")?.attributes.rowLevelSecurity;

  it("reports row-level security enabled on every table", () => {
    expect(rls("create table public.a (id int);\nalter table public.a enable row level security;\n")).toBe("enabled");
  });

  it("reports partial coverage", () => {
    expect(rls("create table a (id int);\ncreate table b (id int);\nalter table a enable row level security;\n")).toBe("partial");
  });

  it("reports row-level security missing", () => {
    expect(rls("create table public.a (id int);\n")).toBe("disabled");
  });

  it("does not count a commented-out statement, or Supabase's own auth tables", () => {
    expect(rls("create table public.a (id int);\n-- alter table public.a enable row level security;\ncreate table auth.extra (id int);\n")).toBe("disabled");
  });

  it("falls back to medium confidence when only the client library is present", () => {
    const e = evidenceOf({ "package.json": pkg(["@supabase/supabase-js"]), "db.ts": `import { createClient } from "@supabase/supabase-js";\nexport const s = createClient;\n` });
    const f = e.facts.find((x) => x.kind === "data_store");
    expect(f?.confidence).toBe("medium");
    expect(f?.attributes.rowLevelSecurity).toBe("unknown");
  });

  it("flags PostgreSQL, MongoDB and Redis clients, and ignores comments", () => {
    const f = factsOf({
      "package.json": pkg(["pg", "mongoose", "ioredis"]),
      "a.ts": `import { Pool } from "pg";\nexport const p = Pool;\n`,
      "b.ts": `import mongoose from "mongoose";\nexport const m = mongoose;\n`,
      "c.ts": `// import Redis from "ioredis";\nexport {};\n`,
    });
    expect(f).toContain("data_store|PostgreSQL|data-store/postgres");
    expect(f).toContain("data_store|MongoDB|data-store/mongodb");
    expect(f.some((x) => x.includes("Redis"))).toBe(false);
  });
});

describe("ORMs: Prisma and Drizzle", () => {
  const SCHEMA = [
    "// provider = \"mysql\" was the old setup",
    "generator client {",
    '  provider = "prisma-client-js"',
    "}",
    "",
    "datasource db {",
    '  provider = "postgresql" // moved from sqlite',
    '  url      = env("DATABASE_URL")',
    "}",
    "",
  ].join("\n");
  const client = `import { PrismaClient } from "@prisma/client";\nexport const db = new PrismaClient();\n`;
  const prisma = (files: Record<string, string>, deps: string[] = []) => ({ "package.json": pkg(["@prisma/client", ...deps]), ...files });
  const stores = (files: Record<string, string>) => evidenceOf(files).facts.filter((f) => f.kind === "data_store");

  it("reads the engine from the Prisma schema's datasource, ignoring comments and the generator", () => {
    const [f, ...rest] = stores(prisma({ "prisma/schema.prisma": SCHEMA, "lib/db.ts": client }));
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ subject: "PostgreSQL", detector: "data-store/prisma", confidence: "high", attributes: { engine: "postgresql" } });
    // The schema line is what states the engine, so it is what the fact cites.
    expect(f!.locations).toEqual([{ file: "prisma/schema.prisma", line: 7 }]);
  });

  it("maps each Prisma provider to its engine", () => {
    const cases: Array<[string, string, string]> = [
      ["postgresql", "PostgreSQL", "postgresql"],
      ["postgres", "PostgreSQL", "postgresql"],
      ["mysql", "MySQL", "mysql"],
      ["sqlite", "SQLite", "sqlite"],
      ["mongodb", "MongoDB", "mongodb"],
      ["sqlserver", "SQL Server", "sqlserver"],
      ["cockroachdb", "CockroachDB", "cockroachdb"],
    ];
    for (const [provider, subject, engine] of cases) {
      const schema = `datasource   main{\n\tprovider='${provider}'\n}\n`.replace(/'/g, '"');
      const f = stores(prisma({ "db/schema.prisma": schema, "src/db.ts": client }));
      expect(f.map((x) => [x.subject, x.attributes.engine]), provider).toEqual([[subject, engine]]);
    }
  });

  it("reads a schema with CRLF endings, the url first and extra datasource fields", () => {
    const schema = [
      "datasource db {",
      '  url        = "postgres://app@db.internal/app" // a literal, not env()',
      '  directUrl  = env("DIRECT_URL")',
      '  extensions = [pgvector(map: "vector")]',
      '  provider   = "postgresql"',
      "}",
      "",
    ].join("\r\n");
    const [f, ...rest] = stores(prisma({ "prisma/schema.prisma": schema, "src/db.ts": client }));
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ subject: "PostgreSQL", attributes: { engine: "postgresql" } });
    expect(f!.locations).toContainEqual({ file: "prisma/schema.prisma", line: 5 });
    expect(JSON.stringify(f)).not.toContain("db.internal");
    expect(JSON.stringify(f)).not.toContain("DIRECT_URL");
  });

  it("reads a one-line datasource, with the provider after a url that holds //", () => {
    const cases: Array<[string, string]> = [
      ['datasource db { provider = "postgresql" url = env("DATABASE_URL") }', "PostgreSQL"],
      ['datasource db { url = "file:./dev.db" provider = "sqlite" }', "SQLite"],
      ['datasource db { url = "mongodb+srv://cluster.example/app" provider = "mongodb" }', "MongoDB"],
    ];
    for (const [schema, subject] of cases) {
      const f = stores(prisma({ "prisma/schema.prisma": `${schema}\n`, "src/db.ts": client }));
      expect(f.map((x) => [x.subject, x.detector]), schema).toEqual([[subject, "data-store/prisma"]]);
      expect(f[0]!.locations).toEqual([{ file: "prisma/schema.prisma", line: 1 }]);
      expect(JSON.stringify(f)).not.toContain("cluster.example");
    }
  });

  it("doesn't read a provider written inside a string, or after a // that ends a line", () => {
    const inString = 'datasource db {\n  url = "x provider = \\"mysql\\""\n}\n';
    expect(stores(prisma({ "prisma/schema.prisma": inString, "src/db.ts": client })).map((x) => x.subject)).toEqual(["SQL database (Prisma)"]);
    const afterComment = 'datasource db {\n  url = "file:./dev.db" // provider = "sqlite"\n}\n';
    expect(stores(prisma({ "prisma/schema.prisma": afterComment, "src/db.ts": client })).map((x) => x.subject)).toEqual(["SQL database (Prisma)"]);
  });

  it("reads a multi-file schema, wherever the datasource block is", () => {
    const f = stores(prisma({ "prisma/schema/models.prisma": "model Note {\n  id Int @id\n}\n", "prisma/schema/base.prisma": SCHEMA, "src/db.ts": client }));
    expect(f.map((x) => x.subject)).toEqual(["PostgreSQL"]);
    expect(f[0]!.locations).toEqual([{ file: "prisma/schema/base.prisma", line: 7 }]);
  });

  it("never records the datasource url or the env variable it names", () => {
    // Built from parts so the repo itself holds nothing shaped like a credentialed URL.
    const url = ["postgresql:", "", ["app", rand(12)].join(":") + "@db.internal:5432", "notes"].join("/");
    const literal = SCHEMA.replace('env("DATABASE_URL")', `"${url}"`);
    for (const schema of [SCHEMA, literal]) {
      const text = JSON.stringify(evidenceOf(prisma({ "prisma/schema.prisma": schema, "src/db.ts": client })));
      expect(text).not.toContain(url);
      expect(text).not.toContain("db.internal");
      expect(text).not.toContain("DATABASE_URL");
      expect(text).not.toContain("env(");
    }
  });

  it("falls back to the library when no schema can be read", () => {
    const [f, ...rest] = stores(prisma({ "src/db.ts": client }));
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ subject: "SQL database (Prisma)", detector: "data-store/prisma", confidence: "medium", attributes: { engine: "sql" } });
    // A schema whose provider is commented out, or names something unknown, says nothing either.
    const commented = stores(prisma({ "prisma/schema.prisma": 'datasource db {\n  // provider = "postgresql"\n}\n', "src/db.ts": client }));
    expect(commented.map((x) => x.subject)).toEqual(["SQL database (Prisma)"]);
    const odd = stores(prisma({ "prisma/schema.prisma": 'datasource db {\n  provider = "somethingelse"\n}\n', "src/db.ts": client }));
    expect(odd.map((x) => x.subject)).toEqual(["SQL database (Prisma)"]);
  });

  it("ignores Prisma named in a README, a comment, a string or a test file", () => {
    const files = prisma({
      "README.md": "```prisma\ndatasource db {\n  provider = \"postgresql\"\n}\n```\n",
      "src/db.ts": `// import { PrismaClient } from "@prisma/client";\nexport const note = "@prisma/client";\n`,
      "src/db.test.ts": client,
      "tests/setup.ts": client,
    });
    expect(stores(files).filter((f) => f.claimType !== "not-found")).toEqual([]);
    // A schema file with no client imported in product code is not a use either.
    expect(stores({ ...files, "prisma/schema.prisma": SCHEMA }).filter((f) => f.claimType !== "not-found")).toEqual([]);
  });

  it("reports Prisma plus a pg import for the same database as one PostgreSQL store", () => {
    const f = stores(prisma({ "prisma/schema.prisma": SCHEMA, "src/db.ts": client, "src/raw.ts": `import { Pool } from "pg";\nexport const p = Pool;\n` }, ["pg"]));
    expect(f.map((x) => `${x.subject}|${x.detector}`)).toEqual(["PostgreSQL|data-store/postgres"]);
    // The schema still backs the one fact, so nothing that supported it is lost.
    expect(f[0]!.locations.map((l) => l.file)).toEqual(["prisma/schema.prisma", "src/raw.ts"]);
    const unknowns = evidenceOf(prisma({ "prisma/schema.prisma": SCHEMA, "src/db.ts": client, "src/raw.ts": `import { Pool } from "pg";\n` }, ["pg"])).unknowns;
    expect(unknowns.filter((u) => u.topic === "Database hosting").map((u) => u.id)).toEqual(["UQ-postgresql-hosting"]);
  });

  it("drops the Prisma fallback once a specific SQL engine is known", () => {
    const f = stores(prisma({ "src/db.ts": client, "src/raw.ts": `import mysql from "mysql2";\nexport const m = mysql;\n` }, ["mysql2"]));
    expect(f.map((x) => x.subject)).toEqual(["MySQL"]);
  });

  it("drops a connection string for the engine Prisma already reports, and keeps one for another store", () => {
    const f = stores(prisma({ "prisma/schema.prisma": SCHEMA, "src/db.ts": client, "docker-compose.yml": "a: postgres://app:${PW}@db/app\nb: redis://cache:6379\n" }));
    expect(f.map((x) => `${x.subject}|${x.detector}`).sort()).toEqual(["PostgreSQL|data-store/prisma", "Redis|data-store/connection-string"]);
  });

  it("drops the Prisma fallback when a connection string names the engine", () => {
    const f = stores(prisma({ "src/db.ts": client, "docker-compose.yml": "a: postgresql://app:${PW}@db/app\n" }));
    expect(f.map((x) => `${x.subject}|${x.detector}`)).toEqual(["PostgreSQL|data-store/connection-string"]);
  });

  it("asks where a Prisma store is hosted with the usual question", () => {
    const ev = evidenceOf(prisma({ "prisma/schema.prisma": SCHEMA, "src/db.ts": client }));
    const q = ev.unknowns.find((u) => u.id === "UQ-postgresql-hosting");
    expect(q?.question).toBe("Where is the PostgreSQL database hosted, and by whom?");
    expect(ev.unknowns.map((u) => u.id)).toContain("UQ-retention-deletion");
  });

  const drizzle = (files: Record<string, string>, deps: string[] = []) => ({ "package.json": pkg(["drizzle-orm", ...deps]), ...files });

  it("reads the engine from Drizzle's schema module", () => {
    const cases: Array<[string, string, string]> = [
      ["pg-core", "PostgreSQL", "postgresql"],
      ["mysql-core", "MySQL", "mysql"],
      ["sqlite-core", "SQLite", "sqlite"],
    ];
    for (const [sub, subject, engine] of cases) {
      const f = stores(drizzle({ "db/schema.ts": `import { integer } from "drizzle-orm/${sub}";\nexport const id = integer;\n` }));
      expect(f.map((x) => [x.subject, x.detector, x.attributes.engine, x.confidence, x.locations[0]]), sub).toEqual([
        [subject, "data-store/drizzle", engine, "high", { file: "db/schema.ts", line: 1 }],
      ]);
    }
  });

  it("falls back to Drizzle when no schema module names the engine, and drops the fallback when one does", () => {
    const db = `import { drizzle } from "drizzle-orm/neon-http";\nimport { eq } from "drizzle-orm";\nexport const x = [drizzle, eq];\n`;
    const only = stores(drizzle({ "db/index.ts": db }));
    expect(only.map((x) => [x.subject, x.attributes.engine, x.confidence])).toEqual([["SQL database (Drizzle)", "sql", "high"]]);
    const both = stores(drizzle({ "db/index.ts": db, "db/schema.ts": `const { pgTable } = require("drizzle-orm/pg-core");\nmodule.exports = pgTable;\n` }));
    expect(both.map((x) => x.subject)).toEqual(["PostgreSQL"]);
  });

  it("ignores Drizzle named in a comment, a string or a test file", () => {
    const f = stores(
      drizzle({
        "db/schema.ts": `// import { pgTable } from "drizzle-orm/pg-core";\nexport const s = "drizzle-orm/mysql-core";\n`,
        "db/schema.test.ts": `import { sqliteTable } from "drizzle-orm/sqlite-core";\nexport const t = sqliteTable;\n`,
      }),
    );
    expect(f.filter((x) => x.claimType !== "not-found")).toEqual([]);
  });

  it("reports Drizzle on pg-core with a postgres driver as one PostgreSQL store", () => {
    const f = stores(
      drizzle(
        {
          "db/schema.ts": `import { pgTable } from "drizzle-orm/pg-core";\nexport const t = pgTable;\n`,
          "db/index.ts": `import { drizzle } from "drizzle-orm/postgres-js";\nimport postgres from "postgres";\nexport const db = drizzle(postgres());\n`,
        },
        ["postgres"],
      ),
    );
    expect(f.map((x) => `${x.subject}|${x.detector}`)).toEqual(["PostgreSQL|data-store/postgres"]);
  });

  it("keeps a high-confidence Drizzle fallback alongside a medium-confidence URL", () => {
    const facts = stores({
      "package.json": pkg(["drizzle-orm"]),
      "src/db.ts": 'import { sql } from "drizzle-orm";\nexport const query = sql`select 1`;\n',
      "docker-compose.yml": "url: postgres://app@db/app\n",
    });
    expect(facts.map((f) => [f.subject, f.detector, f.confidence])).toEqual(expect.arrayContaining([
      ["SQL database (Drizzle)", "data-store/drizzle", "high"],
      ["PostgreSQL", "data-store/connection-string", "medium"],
    ]));
  });

  it("reports Prisma and Drizzle on the same engine as one store, and different engines separately", () => {
    const same = stores({
      "package.json": pkg(["@prisma/client", "drizzle-orm"]),
      "prisma/schema.prisma": SCHEMA,
      "src/db.ts": client,
      "src/schema.ts": `import { pgTable } from "drizzle-orm/pg-core";\nexport const t = pgTable;\n`,
    });
    expect(same.map((x) => `${x.subject}|${x.detector}`)).toEqual(["PostgreSQL|data-store/prisma"]);
    const different = stores({
      "package.json": pkg(["@prisma/client", "drizzle-orm"]),
      "prisma/schema.prisma": SCHEMA,
      "src/db.ts": client,
      "src/cache.ts": `import { sqliteTable } from "drizzle-orm/sqlite-core";\nexport const t = sqliteTable;\n`,
    });
    expect(different.map((x) => x.subject).sort()).toEqual(["PostgreSQL", "SQLite"]);
  });
});

describe("SQLite, TypeORM, Knex and Sequelize", () => {
  const stores = (files: Record<string, string>) => evidenceOf(files).facts.filter((f) => f.kind === "data_store" && f.claimType !== "not-found");
  const summary = (files: Record<string, string>) => stores(files).map((f) => `${f.subject}|${f.detector}|${f.attributes.engine}|${f.confidence}`);

  it.each([
    ["better-sqlite3", `import Database from "better-sqlite3";\nexport const db = new Database("notes.db");\n`],
    ["sqlite3", `const sqlite3 = require("sqlite3");\nexport const db = new sqlite3.Database("notes.db");\n`],
    ["@libsql/client", `import { createClient } from "@libsql/client";\nexport const db = createClient({ url: "file:notes.db" });\n`],
    ["@libsql/client", `const { createClient } = require("@libsql/client/web");\nmodule.exports = createClient;\n`],
    ["better-sqlite3", `export const open = async () => new (await import("better-sqlite3")).default(":memory:");\n`],
  ])("reports SQLite when %s is imported, at the import line", (dep, code) => {
    const [f, ...rest] = stores({ "package.json": pkg([dep]), "src/db.ts": code });
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ subject: "SQLite", detector: "data-store/sqlite", confidence: "high", claimType: "observed", attributes: { engine: "sqlite" } });
    // The claim says only that SQLite is used, not what is kept in it.
    expect(f!.claim).toBe("The app uses SQLite.");
    expect(f!.locations).toEqual([{ file: "src/db.ts", line: 1 }]);
  });

  it.each([
    ["typeorm", "TypeORM", "medium", `import { DataSource } from "typeorm";\nexport const ds = new DataSource({});\n`],
    ["knex", "Knex", "high", `import knex from "knex";\nexport const db = knex({});\n`],
    ["sequelize", "Sequelize", "high", `const { Sequelize } = require("sequelize");\nexport const db = new Sequelize();\n`],
  ])("reports a generic SQL database when only %s is imported", (dep, name, confidence, code) => {
    const [f, ...rest] = stores({ "package.json": pkg([dep]), "src/db.ts": code });
    expect(rest).toEqual([]);
    expect(f).toMatchObject({ subject: `SQL database (${name})`, detector: `data-store/${dep}`, confidence, attributes: { engine: "sql" } });
    expect(f!.claim).toBe(`The app uses ${name}, but its imports don't show which database engine it connects to.`);
    expect(f!.locations).toEqual([{ file: "src/db.ts", line: 1 }]);
  });

  it("does not read the engine from TypeORM's or Knex's connection options", () => {
    // `type: "postgres"` and `client: "pg"` are strings in an options object: the engine is never guessed from them.
    expect(
      summary({
        "package.json": pkg(["typeorm", "knex"]),
        "src/db.ts": `import { DataSource } from "typeorm";\nimport knex from "knex";\nexport const ds = new DataSource({ type: "postgres" });\nexport const k = knex({ client: "pg" });\n`,
      }),
    ).toEqual(["SQL database (Knex)|data-store/knex|sql|high", "SQL database (TypeORM)|data-store/typeorm|sql|medium"]);
  });

  it.each([
    ["typeorm", "pg", `import pg from "pg";\nexport const p = pg;\n`, "PostgreSQL|data-store/postgres|postgres|high"],
    ["knex", "mysql2", `import mysql from "mysql2";\nexport const m = mysql;\n`, "MySQL|data-store/mysql|mysql|high"],
  ])("reports only the specific engine when %s sits on %s", (orm, driver, driverCode, expected) => {
    const s = summary({ "package.json": pkg([orm, driver]), "src/orm.ts": `import * as orm from "${orm}";\nexport const o = orm;\n`, "src/driver.ts": driverCode });
    expect(s).toEqual([expected]);
  });

  // A bare SQLite import can be a local cache or a one-off script, so it doesn't show which engine an ORM uses.
  it.each([
    ["typeorm", "TypeORM", "medium"],
    ["knex", "Knex", "high"],
    ["sequelize", "Sequelize", "high"],
  ])("keeps %s's generic fact next to a SQLite driver import", (orm, name, confidence) => {
    const e = evidenceOf({
      "package.json": pkg([orm, "sqlite3"]),
      "src/orm.ts": `import * as orm from "${orm}";\nexport const o = orm;\n`,
      "src/cache.ts": `import sqlite3 from "sqlite3";\nexport const s = sqlite3;\n`,
    });
    const s = e.facts.filter((f) => f.kind === "data_store" && f.claimType !== "not-found").map((f) => `${f.subject}|${f.detector}|${f.confidence}`);
    expect(s).toEqual([`SQL database (${name})|data-store/${orm}|${confidence}`, "SQLite|data-store/sqlite|high"]);
    expect(e.unknowns.map((u) => u.id)).toEqual(["UQ-retention-deletion", "UQ-sql-database-hosting", "UQ-sqlite-hosting"]);
  });

  it("keeps Knex on pg next to a better-sqlite3 cache, with both hosting questions", () => {
    const e = evidenceOf({
      "package.json": pkg(["knex", "pg", "better-sqlite3"]),
      "src/db.js": `const knex = require("knex");\nmodule.exports = knex({ client: "pg", connection: process.env.DATABASE_URL });\n`,
      "src/cache.ts": `import Database from "better-sqlite3";\nexport const cache = new Database("cache.db");\n`,
    });
    const s = e.facts.filter((f) => f.kind === "data_store" && f.claimType !== "not-found");
    expect(s.map((f) => `${f.subject}|${f.detector}`)).toEqual(["SQL database (Knex)|data-store/knex", "SQLite|data-store/sqlite"]);
    expect(s.map((f) => f.locations)).toEqual([[{ file: "src/db.js", line: 1 }], [{ file: "src/cache.ts", line: 1 }]]);
    expect(e.unknowns.map((u) => u.id)).toEqual(["UQ-retention-deletion", "UQ-sql-database-hosting", "UQ-sqlite-hosting"]);
  });

  it("still drops a generic fact when an ORM itself names SQLite", () => {
    // Drizzle's sqlite-core and Prisma's provider are the ORM saying which engine it runs on.
    expect(
      summary({
        "package.json": pkg(["knex", "drizzle-orm", "better-sqlite3"]),
        "src/q.ts": `import knex from "knex";\nexport const k = knex;\n`,
        "db/schema.ts": `import { sqliteTable } from "drizzle-orm/sqlite-core";\nexport const t = sqliteTable;\n`,
        "db/index.ts": `import Database from "better-sqlite3";\nexport const db = new Database("app.db");\n`,
      }),
    ).toEqual(["SQLite|data-store/sqlite|sqlite|high"]);
    expect(
      summary({
        "package.json": pkg(["typeorm", "@prisma/client"]),
        "src/t.ts": `import { DataSource } from "typeorm";\nexport const d = DataSource;\n`,
        "src/p.ts": `import { PrismaClient } from "@prisma/client";\nexport const p = new PrismaClient();\n`,
        "prisma/schema.prisma": `datasource db {\n  provider = "sqlite"\n  url = "file:dev.db"\n}\n`,
      }).map((x) => x.split("|")[0]),
    ).toEqual(["SQLite"]);
  });

  it("keeps one SQLite fact when Drizzle names SQLite and a SQLite driver is imported", () => {
    const s = stores({
      "package.json": pkg(["drizzle-orm", "better-sqlite3"]),
      "db/schema.ts": `import { sqliteTable } from "drizzle-orm/sqlite-core";\nexport const t = sqliteTable;\n`,
      "db/index.ts": `import Database from "better-sqlite3";\nexport const db = new Database("app.db");\n`,
    });
    expect(s.map((f) => `${f.subject}|${f.detector}`)).toEqual(["SQLite|data-store/sqlite"]);
    expect(s[0]!.locations).toEqual([
      { file: "db/index.ts", line: 1 },
      { file: "db/schema.ts", line: 1 },
    ]);
  });

  it("asks where the SQLite database is hosted, with the existing question", () => {
    const u = evidenceOf({ "package.json": pkg(["better-sqlite3"]), "src/db.ts": `import Database from "better-sqlite3";\nexport const db = new Database("x.db");\n` }).unknowns;
    expect(u.map((x) => x.id)).toEqual(["UQ-retention-deletion", "UQ-sqlite-hosting"]);
    expect(u[1]!.question).toBe("Where is the SQLite database hosted, and by whom?");
  });

  it.each(["better-sqlite3", "sqlite3", "@libsql/client", "typeorm", "knex", "sequelize"])("ignores %s named in a comment, a string or a test file", (dep) => {
    const code = `import x from "${dep}";\nexport const y = x;\n`;
    const s = stores({
      "package.json": pkg([dep]),
      "src/db.ts": `// import x from "${dep}";\n/* require("${dep}") */\nexport const note = "we could use ${dep} here";\nexport const lazy = "import x from '${dep}'";\n`,
      "src/db.test.ts": code,
      "test/db.ts": code,
      "__mocks__/db.ts": code,
    });
    expect(s).toEqual([]);
  });

  it("does not take a near-miss package for one of these", () => {
    const s = stores({
      "package.json": pkg(["sqlite", "knex-utils", "sequelize-typescript", "typeorm-naming-strategies"]),
      "src/db.ts": `import { open } from "sqlite";\nimport k from "knex-utils";\nimport { Model } from "sequelize-typescript";\nimport n from "typeorm-naming-strategies";\nexport const x = [open, k, Model, n];\n`,
    });
    expect(s).toEqual([]);
  });
});

describe("secret handling", () => {
  it("records secret-named environment variables by name only", () => {
    const e = evidenceOf({ "package.json": pkg(), "a.ts": `export const k = process.env.STRIPE_SECRET_KEY;\nexport const d = process.env.DATABASE_URL;\n` });
    expect(e.facts.find((f) => f.detector === "secrets/env-usage")?.attributes.keyNames).toEqual(["DATABASE_URL", "STRIPE_SECRET_KEY"]);
  });

  it("ignores ordinary and public variables, and env names inside strings", () => {
    const e = evidenceOf({
      "package.json": pkg(),
      "a.ts": `export const a = process.env.NODE_ENV;\nexport const b = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;\nexport const c = "process.env.SECRET_KEY";\n`,
    });
    expect(e.facts.some((f) => f.detector === "secrets/env-usage")).toBe(false);
  });

  it("flags a key-shaped value without recording it", () => {
    const key = `ghp_${rand(36)}`;
    const e = evidenceOf({ "package.json": pkg(), "a.ts": `export const t = "${key}";\n` });
    const f = e.facts.find((x) => x.detector === "secrets/hardcoded-patterns");
    expect(f?.claimType).toBe("observed");
    expect(JSON.stringify(e)).not.toContain(key);
  });

  it("reports 'not found' (never 'none exist') when nothing matches", () => {
    const e = evidenceOf({ "package.json": pkg(), "a.ts": `export const a = 1;\n` });
    const f = e.facts.find((x) => x.detector === "secrets/hardcoded-patterns");
    expect(f?.claimType).toBe("not-found");
    expect(f?.confidence).toBe("medium");
  });
});

describe("logging", () => {
  const logs = (code: string) => factsOf({ "package.json": pkg(), "r.ts": code }).includes("logging|Server logs|logging/request-body");

  it("flags a logged request body, directly or through a variable", () => {
    expect(logs(`export async function POST(req: Request) {\n  console.log(await req.json());\n}\n`)).toBe(true);
    expect(logs(`export async function POST(req: Request) {\n  const body = await req.json();\n  console.log("got", body);\n}\n`)).toBe(true);
    expect(logs(`export const h = (req: any, logger: any) => logger.info({ body: req.body }, "in");\n`)).toBe(true);
  });

  it("ignores logs that do not include a body", () => {
    expect(logs(`export const h = (req: any) => console.log("started", req.params.id);\n`)).toBe(false);
    expect(logs(`export const h = (req: any, logger: any) => logger.info({ path: req.url });\n`)).toBe(false);
    expect(logs(`export const h = () => console.log("hello");\n`)).toBe(false);
  });

  it("does not treat an unrelated variable called body as a request", () => {
    expect(logs(`export const h = () => {\n  const body = "static";\n  console.log(body);\n};\n`)).toBe(false);
  });
});

describe("client-side exposure", () => {
  it("flags a secret-named variable with a public prefix", () => {
    const e = evidenceOf({ "package.json": pkg(), "a.tsx": `export const k = process.env.NEXT_PUBLIC_OPENAI_API_KEY;\n` });
    expect(e.facts.some((f) => f.kind === "client_side_exposure" && f.claimType === "observed")).toBe(true);
  });

  it("does not flag the Supabase anon key or an ordinary public URL (public by design)", () => {
    const e = evidenceOf({
      "package.json": pkg(),
      "a.tsx": `export const a = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;\nexport const u = process.env.NEXT_PUBLIC_SITE_URL;\n`,
    });
    expect(e.facts.some((f) => f.kind === "client_side_exposure" && f.claimType === "observed")).toBe(false);
  });
});

describe("unknowns", () => {
  it("asks only what the facts make relevant", () => {
    const e = evidenceOf({ "package.json": pkg(["openai"]), "a.ts": `import OpenAI from "openai";\nexport const c = new OpenAI();\n` });
    expect(e.unknowns.map((u) => u.id)).toEqual(["UQ-openai-data-use"]);
  });

  it("asks about hosting for a project with no backend signals", () => {
    const e = evidenceOf({ "index.html": "<p>hi</p>" });
    expect(e.unknowns.map((u) => u.id)).toEqual(["UQ-hosting-location"]);
  });
});

describe("local models and routers", () => {
  const flowOf = (dep: string, code: string) => {
    const facts = evidenceOf({ "package.json": pkg([dep]), "src/ai.ts": code }).facts.filter((f) => f.kind === "data_flow");
    return facts.map((f) => `${f.subject}|${f.confidence}|${f.locations?.[0]?.line}`);
  };
  // The issue's example: request text passed to `ollama.chat`.
  const ollamaChat = `import ollama from "ollama";\nexport async function summarise(req: Request) {\n  const body = await req.json();\n  return ollama.chat({ model: "llama3", messages: [{ role: "user", content: body.text }] });\n}\n`;

  it("reports Ollama at its import line, without claiming the data stays on the machine", () => {
    const e = evidenceOf({ "package.json": pkg(["ollama"]), "app/api/summarise/route.ts": `// summaries\n${ollamaChat}` });
    const f = e.facts.find((x) => x.detector === "ai-provider/ollama-sdk");
    expect(f?.subject).toBe("Ollama");
    expect(f?.locations).toEqual([{ file: "app/api/summarise/route.ts", line: 2 }]);
    expect(f?.attributes).toMatchObject({ sdk: "ollama", runsOn: "server", model: "llama3" });
    expect(f?.claim).toBe("The app uses the Ollama client library from server code. The scan doesn't read where the Ollama server it talks to runs: it can be this machine or another one.");
    for (const fact of e.facts.filter((x) => x.subject === "Ollama")) expect(fact.claim).not.toMatch(/\blocal\b|stays|never leaves|not a (third party|subprocessor)/i);
  });

  it("traces request text into ollama.chat and ollama.generate, and through a client instance", () => {
    expect(flowOf("ollama", ollamaChat)).toEqual(["Ollama|high|4"]);
    const generate = `import ollama from "ollama";\nexport function draft(note: string) {\n  return ollama.generate({ model: "llama3", prompt: \`Draft a reply to: \${note}\` });\n}\n`;
    expect(flowOf("ollama", generate)).toEqual(["Ollama|high|3"]);
    const client = `import { Ollama } from "ollama";\nconst client = new Ollama({ host: process.env.OLLAMA_HOST });\nexport function ask(q: string) {\n  return client.chat({ model: "m", messages: [{ role: "user", content: q }] });\n}\n`;
    expect(flowOf("ollama", client)).toEqual(["Ollama|high|4"]);
    const fixed = `import ollama from "ollama";\nexport const r = ollama.generate({ model: "m", prompt: "Say hello." });\n`;
    expect(flowOf("ollama", fixed)).toEqual([]);
  });

  it("reads bare chat and generate calls as Ollama's only in a file that imports Ollama", () => {
    const openai = `import OpenAI from "openai";\nconst bot = new OpenAI();\nexport function ask(text: string) {\n  return [bot.generate({ prompt: text }), bot.chat({ messages: [{ role: "user", content: text }] })];\n}\n`;
    expect(flowOf("openai", openai)).toEqual([]);
    const localFn = `import ollama from "ollama";\nexport const o = ollama;\nfunction generate(x: unknown) { return x; }\nexport function ask(q: string) {\n  return generate({ prompt: q });\n}\n`;
    expect(flowOf("ollama", localFn)).toEqual([]);
  });

  it("traces request text through OpenRouter's chat.send and through its AI SDK provider", () => {
    const send = `import { OpenRouter } from "@openrouter/sdk";\nconst openRouter = new OpenRouter();\nexport function ask(q: string) {\n  return openRouter.chat.send({ chatRequest: { model: "openai/gpt-4o", messages: [{ role: "user", content: q }] } });\n}\n`;
    expect(flowOf("@openrouter/sdk", send)).toEqual(["OpenRouter|high|4"]);
    const viaAiSdk = `import { generateText } from "ai";\nimport { openrouter } from "@openrouter/ai-sdk-provider";\nexport function ask(question: string) {\n  return generateText({ model: openrouter("anthropic/claude-3.5-sonnet"), prompt: question });\n}\n`;
    const e = evidenceOf({ "package.json": pkg(["ai", "@openrouter/ai-sdk-provider"]), "src/ai.ts": viaAiSdk });
    expect(e.facts.filter((f) => f.kind === "ai_provider").map((f) => f.subject)).toEqual(["OpenRouter"]);
    expect(e.facts.filter((f) => f.kind === "data_flow").map((f) => `${f.subject}|${f.confidence}`)).toEqual(["OpenRouter|high"]);
  });

  it("says OpenRouter forwards to vendors the scan doesn't identify", () => {
    const e = evidenceOf({ "package.json": pkg(["@openrouter/sdk"]), "src/ai.ts": `import { OpenRouter } from "@openrouter/sdk";\nexport const c = new OpenRouter();\n` });
    expect(e.facts.find((f) => f.detector === "ai-provider/openrouter")?.claim).toBe(
      "The app uses the OpenRouter SDK from server code. OpenRouter forwards requests to model vendors chosen by model name and its routing settings, which the scan doesn't identify.",
    );
  });

  it("asks where the Ollama server runs, and which vendors a router sends to", () => {
    const ollama = evidenceOf({ "package.json": pkg(["ollama"]), "src/ai.ts": `import ollama from "ollama";\nexport const c = ollama;\n` });
    expect(ollama.unknowns.map((u) => u.id)).toEqual(["UQ-ollama-data-use", "UQ-ollama-server-location"]);
    const where = ollama.unknowns.find((u) => u.id === "UQ-ollama-server-location")!;
    expect(where.question).toBe("Where does the Ollama server that this code calls run (on the same machine, on a server you run, or at a hosting provider), and who operates it?");
    expect(where.relatedFacts).toEqual(ollama.facts.filter((f) => f.subject === "Ollama").map((f) => f.id));
    const router = evidenceOf({ "package.json": pkg(["@openrouter/sdk"]), "src/ai.ts": `import { OpenRouter } from "@openrouter/sdk";\nexport const c = new OpenRouter();\n` });
    expect(router.unknowns.map((u) => u.id)).toEqual(["UQ-openrouter-data-use", "UQ-openrouter-routed-vendors"]);
    expect(router.unknowns.find((u) => u.id === "UQ-openrouter-routed-vendors")?.question).toBe("Which model vendors does OpenRouter route this app's requests to?");
  });

  it("raises neither question for a provider that is not a local model or a router", () => {
    const e = evidenceOf({ "package.json": pkg(["openai"]), "src/ai.ts": `import OpenAI from "openai";\nexport const c = new OpenAI();\n` });
    expect(e.unknowns.map((u) => u.id)).toEqual(["UQ-openai-data-use"]);
  });

  it("does not report Ollama from a README, a comment, a string or a test that imports it", () => {
    const f = factsOf({
      "package.json": pkg(["ollama", "@openrouter/sdk"]),
      "README.md": "We may run models with `import ollama from \"ollama\"` one day.\n",
      "src/options.ts": `// import ollama from "ollama";\nexport const RUNTIMES = ["ollama", "@openrouter/sdk"];\nexport const note = 'ollama.chat({ messages })';\n`,
      "src/ai.test.ts": ollamaChat,
    });
    expect(f.filter((x) => x.startsWith("ai_provider") || x.startsWith("data_flow"))).toEqual([]);
  });
});

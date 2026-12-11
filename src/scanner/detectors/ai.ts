import type { FactDraft } from "../../evidence/build.js";
import { walkAst } from "../../core/js.js";
import type { Node } from "@babel/types";
import { boundNames, calls, chainOf, dynamicRoots, endsWith, firstStringProperty, lineOf, localBinding, namedImports, paramNames, requestVariables } from "../ast.js";
import { importsModule, importsPy } from "../context.js";
import { aiPayload, firstStringKwarg, withinModule } from "../python/parse.js";
import type { Detector, JsFile, ScanContext } from "../types.js";

interface ProviderSpec {
  id: string;
  subject: string;
  /** Importing any of these means the provider's SDK is in use. */
  packages: string[];
  /** Python modules that mean the same provider. */
  pyModules: string[];
  /**
   * Call shapes too generic to read in every AI file (`co.chat(...)`), read only in files that import
   * this provider, and only as a method on an object. `js` and `py` are dotted-name tails.
   */
  calls?: { js?: string[][]; py?: string[][] };
  /** Command classes whose constructor takes the prompt: `new ConverseCommand({ messages })`. */
  commands?: string[];
  /** What the claim calls the package. Defaults to "SDK"; empty when the subject already names it ("Vercel AI SDK"). */
  library?: string;
  /** A sentence added to the claim when the code alone can't say where the data goes. */
  caveat?: string;
  /** A question this provider raises besides its data-use one, linked to its facts. */
  question?: { key: string; topic: string; question: string; why: string };
  /** The data-use question, when the default one (an account setting at the provider) doesn't fit. */
  dataUse?: { question: string; why: string };
  /** Where prompts go, as the data-flow claim says it. Defaults to "sent to <subject>". */
  flowTo?: string;
}

const routerQuestion = (subject: string): ProviderSpec["question"] => ({
  key: `${subject.toLowerCase()}-routed-vendors`,
  topic: "AI routing",
  question: `Which model vendors does ${subject} route this app's requests to?`,
  why: `${subject} picks the vendor from model names and configuration, so the scan can't tell which vendors receive the data.`,
});

export const AI_PROVIDERS: ProviderSpec[] = [
  { id: "ai-provider/openai-sdk", subject: "OpenAI", packages: ["openai", "@ai-sdk/openai", "@langchain/openai"], pyModules: ["openai", "langchain_openai"] },
  { id: "ai-provider/anthropic-sdk", subject: "Anthropic", packages: ["@anthropic-ai/sdk", "@ai-sdk/anthropic", "@langchain/anthropic"], pyModules: ["anthropic", "langchain_anthropic"] },
  { id: "ai-provider/google-sdk", subject: "Google AI", packages: ["@google/generative-ai", "@google/genai", "@ai-sdk/google", "@langchain/google-genai"], pyModules: ["google.generativeai", "google.genai", "langchain_google_genai", "vertexai"] },
  { id: "ai-provider/mistral-sdk", subject: "Mistral", packages: ["@mistralai/mistralai", "@ai-sdk/mistral", "@langchain/mistralai"], pyModules: ["mistralai", "langchain_mistralai"] },
  {
    id: "ai-provider/cohere-sdk",
    subject: "Cohere",
    packages: ["cohere-ai", "@ai-sdk/cohere", "@langchain/cohere"],
    pyModules: ["cohere", "langchain_cohere"],
    calls: { js: [["chat"], ["chatStream"]], py: [["chat"], ["chat_stream"]] },
  },
  { id: "ai-provider/groq-sdk", subject: "Groq", packages: ["groq-sdk", "@ai-sdk/groq", "@langchain/groq"], pyModules: ["groq", "langchain_groq"] },
  {
    id: "ai-provider/bedrock-sdk",
    subject: "AWS Bedrock",
    packages: ["@aws-sdk/client-bedrock-runtime", "@ai-sdk/amazon-bedrock", "@langchain/aws"],
    pyModules: ["langchain_aws"],
    commands: ["ConverseCommand", "ConverseStreamCommand"],
  },
  {
    id: "ai-provider/ollama-sdk",
    subject: "Ollama",
    packages: ["ollama"],
    pyModules: ["ollama", "langchain_ollama"],
    calls: { js: [["chat"], ["generate"]], py: [["chat"], ["generate"]] },
    library: "client library",
    // Ollama's server can run on this machine or anywhere else, so the claim never says the data stays local.
    caveat: "The scan doesn't read where the Ollama server it talks to runs: it can be this machine or another one.",
    question: {
      key: "ollama-server-location",
      topic: "AI model hosting",
      question: "Where does the Ollama server that this code calls run (on the same machine, on a server you run, or at a hosting provider), and who operates it?",
      why: "The scan doesn't read the server's address, and an address alone doesn't show who runs the server.",
    },
    // A server you may run yourself has no provider account, so the data-use question doesn't assume one.
    dataUse: {
      question: "Is anything this code sends to the Ollama server kept, logged or used to train models, by you or by whoever runs the server for you?",
      why: "That depends on who runs the server and how it is set up, which the code doesn't show.",
    },
  },
  {
    id: "ai-provider/litellm",
    subject: "LiteLLM",
    packages: [],
    pyModules: ["litellm"],
    calls: { py: [["completion"], ["acompletion"]] },
    library: "library",
    caveat: "LiteLLM sends requests on to model vendors chosen by model name and configuration, which the scan doesn't identify.",
    question: routerQuestion("LiteLLM"),
    // The library is the code path, not where the data goes, and it has no account of its own to configure.
    flowTo: "the app sends to models through the LiteLLM library",
    dataUse: {
      question: "Do the model vendors that this code reaches through LiteLLM keep what it sends them or use it to train models?",
      why: "That depends on each vendor's terms and settings, which the code doesn't show.",
    },
  },
  {
    id: "ai-provider/openrouter",
    subject: "OpenRouter",
    packages: ["@openrouter/sdk", "@openrouter/ai-sdk-provider"],
    pyModules: [],
    calls: { js: [["chat", "send"]] },
    caveat: "OpenRouter forwards requests to model vendors chosen by model name and its routing settings, which the scan doesn't identify.",
    question: routerQuestion("OpenRouter"),
  },
  { id: "ai-provider/vercel-ai-sdk", subject: "Vercel AI SDK", packages: ["ai"], pyModules: [], library: "" },
];

/**
 * Supported AI packages the product declares: dependency names in a package.json outside tests, specs and fixtures,
 * which the provider detectors' own code reading leaves out too. Text elsewhere in a manifest, or in code, is not a declaration.
 */
export const declaredAiPackages = (ctx: ScanContext): string[] => [...new Set(AI_PROVIDERS.flatMap((p) => p.packages).filter((pkg) => ctx.hasProductDep(pkg)))];

/** The subject followed by its library word ("OpenAI SDK"), or the subject alone when the word is empty. */
export const libraryName = (spec: ProviderSpec, word = spec.library ?? "SDK") => (spec.library === "" || word === "" ? spec.subject : `${spec.subject} ${word}`);

const withCaveat = (spec: ProviderSpec, claim: string) => (spec.caveat ? `${claim} ${spec.caveat}` : claim);

/** The provider(s) a file uses. A file using a named provider plus the Vercel SDK reports only the named provider. */
function providersIn(f: JsFile): ProviderSpec[] {
  const used = AI_PROVIDERS.filter((p) => p.packages.some((pkg) => importsModule(f, pkg)));
  const named = used.filter((p) => p.subject !== "Vercel AI SDK");
  return named.length > 0 ? named : used;
}

/** Where the code runs, as far as the file shows. Honest about not knowing. */
function runsOn(f: JsFile): "browser" | "server" | "unclear" {
  if (f.isClient) return "browser";
  if (/(^|\/)(api|server|routes?|actions)(\/|\.)|route\.[cm]?[jt]s$/.test(f.file) || !/\.[jt]sx$/.test(f.file)) return "server";
  return "unclear";
}

function aiProviderDetector(spec: ProviderSpec): Detector {
  const name = libraryName(spec);
  return {
    id: spec.id,
    skipReason: (ctx) => (ctx.hasDep(...spec.packages) || (spec.pyModules.length > 0 && ctx.hasPyImport(...spec.pyModules)) ? null : `no ${spec.subject} package in dependencies`),
    run: (ctx) => [
      ...ctx.py
        .filter((f) => spec.pyModules.length > 0 && importsPy(f, ...spec.pyModules))
        .map((f): FactDraft => {
          const imp = importsPy(f, ...spec.pyModules);
          const model = firstStringKwarg(f.lines, "model");
          return {
            kind: "ai_provider",
            subject: spec.subject,
            claim: withCaveat(spec, `The app uses the ${name} from server code.`),
            attributes: { sdk: imp?.module ?? spec.pyModules[0]!, runsOn: "server", ...(model ? { model } : {}) },
            confidence: "high",
            detector: spec.id,
            key: f.file,
            locations: [{ file: f.file, ...(imp?.line ? { line: imp.line } : {}) }],
          };
        }),
      ...ctx.js
        .filter((f) => providersIn(f).includes(spec))
        .map((f): FactDraft => {
          const imp = spec.packages.map((p) => importsModule(f, p)).find(Boolean);
          const model = firstStringProperty(f.ast, "model");
          const where = runsOn(f);
          return {
            kind: "ai_provider",
            subject: spec.subject,
            claim: withCaveat(
              spec,
              where === "browser"
                ? `The browser code imports the ${name}.`
                : `The app uses the ${name}${where === "server" ? " from server code" : ""}.`,
            ),
            attributes: { sdk: imp?.source ?? spec.packages[0]!, runsOn: where, ...(model ? { model } : {}) },
            confidence: "high",
            detector: spec.id,
            key: f.file,
            locations: [{ file: f.file, ...(imp?.line ? { line: imp.line } : {}) }],
          };
        }),
    ],
  };
}

/**
 * Calls that send a prompt or input to a model. Each counts only on a receiver (`client.messages.create(…)`,
 * `this.client.images.generate(…)`): the SDK is always called through a client, so a bare `messages.create(…)`,
 * `images.generate(…)` or `chat.completions.create(…)` is the project's own object, even in a file that imports an SDK.
 * See `isAiCallChain`.
 */
const AI_CALL_TAILS: string[][] = [
  ["chat", "completions", "create"],
  ["chat", "completions", "stream"],
  ["chat", "completions", "parse"],
  ["responses", "create"],
  ["responses", "parse"],
  ["completions", "create"],
  ["embeddings", "create"],
  ["messages", "create"],
  ["messages", "stream"],
  ["images", "generate"],
  ["images", "edit"],
  ["generateContent"],
  ["generateContentStream"],
  ["chat", "complete"],
  ["chat", "stream"],
];
/** A chain ends in one of `AI_CALL_TAILS` with something before it, and is not itself a whole tail (`chat.completions.create`). */
const isAiCallChain = (chain: string[]): boolean =>
  AI_CALL_TAILS.some((t) => chain.length > t.length && endsWith(chain, t)) && !AI_CALL_TAILS.some((t) => chain.length === t.length && endsWith(chain, t));
const AI_CALL_FUNCTIONS = new Set(["generateText", "streamText", "generateObject", "streamObject", "embed", "embedMany"]);
/**
 * The module that exports `AI_CALL_FUNCTIONS`. A bare call counts only when its name is imported from it:
 * `import { generateText } from "ai"` makes `generateText(...)` a model call, `import { generateText as gt } from "ai"`
 * makes `gt(...)` one, and a `generateText` defined in the file or imported from elsewhere is not.
 */
const AI_CALL_MODULES = new Set(["ai"]);
const CONTENT_KEYS = new Set(["content", "prompt", "input", "contents", "text", "system", "messages"]);
/**
 * Calls that take the prompt itself as their first argument (`model.generateContent(prompt)`), read only
 * on a receiver and only in files that import Google's own SDK (`POSITIONAL_PROMPT_SDKS`). Other SDKs take
 * an options object there, and other objects have methods of the same name, so elsewhere it is not read.
 */
const POSITIONAL_PROMPT_TAILS: string[][] = [["generateContent"], ["generateContentStream"]];
/** Google's own SDKs, whose `generateContent` takes the prompt positionally. */
const POSITIONAL_PROMPT_SDKS = { js: ["@google/generative-ai", "@google/genai"], py: ["google.generativeai", "google.genai"] };
/** Argument shapes that can carry text: a fixed string has no roots, so it still gives nothing. */
const POSITIONAL_PROMPT_TYPES = new Set(["Identifier", "TemplateLiteral", "BinaryExpression", "ArrayExpression"]);

/**
 * LangChain.js ships one package per provider (`@langchain/groq`), listed in that provider's `packages`. Generic
 * LangChain modules (`@langchain/core`, `langchain`, `@langchain/community`) name no provider and are in no list.
 */
const isLangChainPackage = (pkg: string): boolean => pkg.startsWith("@langchain/");
/** Methods on a LangChain model that send it input, read only on a model built in the same file. */
const LANGCHAIN_SENDS = new Set(["invoke", "stream"]);

/**
 * Variables holding a model built in this file from a provider's LangChain package: `const model = new ChatGroq(…)`,
 * where `ChatGroq` is imported by name from `@langchain/groq`. A name bound or assigned more than once in the file
 * (another variable, a parameter, a function, a class, or `model = …`) is left out, since a call on it may not be that model.
 */
function langChainModels(f: JsFile, providers: ProviderSpec[]): Set<string> {
  const modules = new Set(providers.flatMap((p) => p.packages.filter(isLangChainPackage)));
  const out = new Set<string>();
  if (modules.size === 0) return out;
  const scope = sdkScope(f, modules);
  const bindings = new Map<string, number>();
  const bind = (name: string) => bindings.set(name, (bindings.get(name) ?? 0) + 1);
  walkAst(f.ast, (n) => {
    if (n.type === "VariableDeclarator") {
      for (const name of boundNames(n.id)) bind(name);
      const init = n.init;
      if (n.id.type === "Identifier" && init?.type === "NewExpression" && init.callee.type === "Identifier" && scope(init.callee.name, init.callee) !== null) out.add(n.id.name);
    } else if ((n.type === "FunctionDeclaration" || n.type === "ClassDeclaration") && n.id) bind(n.id.name);
    else if (n.type === "CatchClause") for (const name of boundNames(n.param)) bind(name);
    else if (n.type === "AssignmentExpression" && n.left.type === "Identifier") bind(n.left.name);
    return undefined;
  });
  for (const name of paramNames(f.ast)) bind(name);
  for (const name of out) if ((bindings.get(name) ?? 0) > 1) out.delete(name);
  return out;
}

/**
 * What a bare name used at a node was imported as from `modules`, or null when it isn't imported from them or
 * something closer re-binds it (a parameter, a local `const`, `let` or `var`, a function, a class).
 */
function sdkScope(f: JsFile, modules: ReadonlySet<string>): (name: string, at: Node) => string | null {
  const imported = namedImports(f.ast, modules);
  let bound: ReturnType<typeof localBinding> | undefined;
  return (name, at) => {
    const original = imported.get(name);
    if (original === undefined) return null;
    return (bound ??= localBinding(f.ast, modules))(at, name) ? null : original;
  };
}

/**
 * Finds model calls whose prompt content comes from somewhere other than a fixed string.
 * "high" when that content traces to a request or a function parameter (a caller supplies it),
 * "medium" when it is dynamic but its source isn't clear.
 */
function payloadIn(f: JsFile, providers: ProviderSpec[]): { confidence: "high" | "medium"; line?: number } | null {
  const requestVars = requestVariables(f.ast);
  const params = paramNames(f.ast);
  const ownTails = providers.flatMap((p) => p.calls?.js ?? []);
  const commands = new Set(providers.flatMap((p) => p.commands ?? []));
  // A bare name is the SDK's only when imported from the SDK's own module; it resolves to the name it was imported as.
  const fnScope = sdkScope(f, AI_CALL_MODULES);
  const commandScope = sdkScope(f, new Set(providers.flatMap((p) => (p.commands ? p.packages : []))));
  let best: { confidence: "high" | "medium"; line?: number } | null = null;
  const positionalSdk = POSITIONAL_PROMPT_SDKS.js.some((m) => importsModule(f, m));
  const models = langChainModels(f, providers);

  // `positional`: a first argument of a shape that can carry text is the prompt. `input`: any first argument is.
  const sends: Array<{ args: Node[]; line?: number; positional?: boolean; input?: boolean }> = [];
  for (const call of calls(f.ast)) {
    const isAiCall =
      (call.chain !== null && isAiCallChain(call.chain)) ||
      (call.chain !== null && call.chain.length === 1 && call.node.type === "CallExpression" && AI_CALL_FUNCTIONS.has(fnScope(call.chain[0]!, call.node.callee) ?? "")) ||
      (call.chain !== null && ownTails.some((t) => call.chain!.length > t.length && endsWith(call.chain, t)));
    // `model.invoke(…)` on a LangChain model built in this file: its first argument is the input itself.
    const langChainSend = call.chain !== null && call.chain.length === 2 && models.has(call.chain[0]!) && LANGCHAIN_SENDS.has(call.chain[1]!);
    if (langChainSend && call.node.type === "CallExpression") {
      sends.push({ args: call.node.arguments, ...(call.line ? { line: call.line } : {}), input: true });
      continue;
    }
    if (isAiCall && call.node.type === "CallExpression") {
      const positional = positionalSdk && call.chain!.length > 1 && POSITIONAL_PROMPT_TAILS.some((t) => endsWith(call.chain, t));
      sends.push({ args: call.node.arguments, ...(call.line ? { line: call.line } : {}), ...(positional ? { positional } : {}) });
    }
  }
  if (commands.size > 0) {
    walkAst(f.ast, (n) => {
      if (n.type !== "NewExpression") return undefined;
      const chain = chainOf(n.callee);
      const line = lineOf(n);
      const name = chain?.length === 1 ? commandScope(chain[0]!, n.callee) : chain?.[chain.length - 1];
      if (name && commands.has(name)) sends.push({ args: n.arguments, ...(line ? { line } : {}) });
      return undefined;
    });
  }

  sends.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  for (const call of sends) {
    const roots = new Set<string>();
    const first = call.args[0];
    if (first && ((call.positional && POSITIONAL_PROMPT_TYPES.has(first.type)) || call.input)) for (const r of dynamicRoots(first)) roots.add(r);
    for (const arg of call.args) {
      walkAst(arg, (n) => {
        if (n.type === "ObjectProperty" && !n.computed) {
          const key = n.key.type === "Identifier" ? n.key.name : n.key.type === "StringLiteral" ? n.key.value : null;
          if (key && CONTENT_KEYS.has(key) && n.value.type !== "StringLiteral") for (const r of dynamicRoots(n.value)) roots.add(r);
        }
        return undefined;
      });
    }
    // `role` and `model` identifiers aren't content; only roots that carry data matter.
    const traced = [...roots].some((r) => requestVars.has(r) || params.has(r) || r === "req" || r === "request");
    if (roots.size === 0) continue;
    const candidate = { confidence: traced ? ("high" as const) : ("medium" as const), ...(call.line ? { line: call.line } : {}) };
    if (!best || (candidate.confidence === "high" && best.confidence !== "high")) best = candidate;
  }
  return best;
}

/** The data-flow claim: prompts "sent to" the provider, or the provider's own wording of where they go. */
const flowClaim = (p: ProviderSpec, confidence: "high" | "medium") => {
  const to = p.flowTo ?? `sent to ${p.subject}`;
  return confidence === "high"
    ? `Text taken from a request or function input is included in prompts ${to}.`
    : `Variable content is included in prompts ${to}; its source isn't clear from the code.`;
};

const dataFlowDetector: Detector = {
  id: "data-flow/ai-request-payload",
  skipReason: (ctx: ScanContext) => (AI_PROVIDERS.some((p) => ctx.hasDep(...p.packages) || (p.pyModules.length > 0 && ctx.hasPyImport(...p.pyModules))) ? null : "no AI SDK in dependencies"),
  run: (ctx) => {
    const facts: FactDraft[] = [];
    for (const f of ctx.py) {
      const providers = AI_PROVIDERS.filter((p) => p.pyModules.length > 0 && importsPy(f, ...p.pyModules));
      if (providers.length === 0) continue;
      const modules = providers.flatMap((p) => p.pyModules);
      // Names imported from the SDK (`from google.generativeai import generate_text`): only these count as bare calls.
      const sdkNames = new Set(f.imports.filter((i) => modules.some((m) => withinModule(i.module, m))).flatMap((i) => i.names));
      const payload = aiPayload(f.lines, f.calls, f.funcs, providers.flatMap((p) => p.calls?.py ?? []), !!importsPy(f, ...POSITIONAL_PROMPT_SDKS.py), sdkNames);
      if (!payload) continue;
      for (const p of providers) {
        facts.push({
          kind: "data_flow",
          subject: p.subject,
          claim: flowClaim(p, payload.confidence),
          attributes: { dataCategories: ["user-supplied content"], destination: p.subject, direction: "outbound" },
          confidence: payload.confidence,
          detector: "data-flow/ai-request-payload",
          key: f.file,
          locations: [{ file: f.file, line: payload.line }],
        });
      }
    }
    for (const f of ctx.js) {
      const providers = providersIn(f);
      if (providers.length === 0) continue;
      const payload = payloadIn(f, providers);
      if (!payload) continue;
      for (const p of providers) {
        facts.push({
          kind: "data_flow",
          subject: p.subject,
          claim: flowClaim(p, payload.confidence),
          attributes: { dataCategories: ["user-supplied content"], destination: p.subject, direction: "outbound" },
          confidence: payload.confidence,
          detector: "data-flow/ai-request-payload",
          key: f.file,
          locations: [{ file: f.file, ...(payload.line ? { line: payload.line } : {}) }],
        });
      }
    }
    return facts;
  },
};

export const aiDetectors: Detector[] = [...AI_PROVIDERS.map(aiProviderDetector), dataFlowDetector];

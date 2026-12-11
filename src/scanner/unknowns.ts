import type { FactDraft, UnknownDraft } from "../evidence/build.js";
import { AI_PROVIDERS } from "./detectors/ai.js";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The question raised when an AI package is declared in package.json but never imported. Becomes `UQ-ai-sdk-declared-unused`. */
const DECLARED_AI_KEY = "ai-sdk-declared-unused";

/** "a", "a and b", "a, b and c". */
const joinNames = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * What the code can't tell us, turned into questions. Each question is raised only when a fact
 * makes it relevant, and its ID comes from its subject so it stays the same between scans.
 */
export function unknownsFor(all: FactDraft[], unanalysed = false, declaredAi: string[] = []): UnknownDraft[] {
  // A "not found" fact is the absence of something; it never makes a question relevant.
  const facts = all.filter((f) => f.claimType !== "not-found");
  const out = new Map<string, UnknownDraft>();
  const add = (u: UnknownDraft) => out.set(u.key, u);

  // A supported AI package is declared but no product code imports it: the scan can neither report it nor rule AI out.
  if (declaredAi.length > 0 && !facts.some((f) => f.kind === "ai_provider")) {
    add({
      key: DECLARED_AI_KEY,
      topic: "AI providers",
      question: `The project declares the ${declaredAi.length === 1 ? "package" : "packages"} ${joinNames(declaredAi)} but no use of ${declaredAi.length === 1 ? "it" : "them"} was read. Which AI providers, if any, does it send data to?`,
      why: "The scan reads imports, not package lists. A declared package that no product code imports doesn't show whether the app uses it, or reaches an AI provider some other way.",
    });
  }

  const providers = [...new Set(facts.filter((f) => f.kind === "ai_provider").map((f) => f.subject))];
  for (const subject of providers) {
    const spec = AI_PROVIDERS.find((p) => p.subject === subject);
    add({
      key: `${slug(subject)}-data-use`,
      topic: "AI provider data use",
      // A local-model runtime or a library has no provider account, so it asks its own way.
      question: spec?.dataUse?.question ?? `Is ${subject}'s data-retention or training opt-out configured on your account?`,
      why: spec?.dataUse?.why ?? "This is an account setting at the provider, not something the code shows.",
      related: [
        { kind: "ai_provider", subject },
        { kind: "data_flow", subject },
      ],
    });
    // A local-model runtime or a router raises its own question: where the server runs, or which vendors it routes to.
    const extra = spec?.question;
    if (extra) add({ ...extra, related: [{ kind: "ai_provider", subject }, { kind: "data_flow", subject }] });
  }

  const stores = [...new Set(facts.filter((f) => f.kind === "data_store").map((f) => f.subject))];
  for (const subject of stores) {
    const isSupabase = subject.startsWith("Supabase");
    const isFirebase = subject.startsWith("Firebase");
    add({
      key: isSupabase ? "supabase-region" : isFirebase ? "firebase-region" : `${slug(subject)}-hosting`,
      topic: isSupabase || isFirebase ? "Data region" : "Database hosting",
      question: isSupabase
        ? "In which region is the Supabase project hosted?"
        : isFirebase
          ? "In which location is the Firebase project hosted?"
          : `Where is the ${subject} database hosted, and by whom?`,
      why: "Hosting is set up outside the code, so a scan can't see it.",
      related: [{ kind: "data_store", subject }],
    });
  }

  if (stores.length > 0) {
    add({
      key: "retention-deletion",
      topic: "Retention",
      question: "How long is user data kept, and what happens to it when a user or customer asks for it to be deleted?",
      why: "No retention or deletion rules can be read from the code alone.",
      related: stores.map((subject) => ({ kind: "data_store" as const, subject })),
    });
  }

  const hasBackendSignals = facts.some((f) => f.kind === "data_store" || f.kind === "ai_provider" || f.kind === "auth");
  // Unread back-end code means "no back end found" would be a guess, so the hosting question isn't raised on that basis.
  if (!hasBackendSignals && !unanalysed) {
    add({
      key: "hosting-location",
      topic: "Hosting",
      question: "Where is the site hosted, and by whom?",
      why: "Hosting is configured outside the code, so a scan can't see it.",
    });
  }

  return [...out.values()];
}

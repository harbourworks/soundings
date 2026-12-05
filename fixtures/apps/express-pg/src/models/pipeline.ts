import { RunnableLambda } from "@langchain/core/runnables";

// Plain text clean-up steps. LangChain's core package names no model provider.
export const tidy = RunnableLambda.from((text: string) => text.trim().replace(/\s+/g, " "));

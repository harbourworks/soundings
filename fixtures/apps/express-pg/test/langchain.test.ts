import { ChatOpenAI } from "@langchain/openai";

// A comparison run kept only in tests; the app itself never imports @langchain/openai.
export const judge = new ChatOpenAI({ model: "gpt-4o-mini" });

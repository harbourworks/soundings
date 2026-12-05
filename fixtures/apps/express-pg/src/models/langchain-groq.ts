import { ChatGroq } from "@langchain/groq";

// We tried @langchain/openai for this and dropped it; Groq is the only model here.
const model = new ChatGroq({ model: "llama-3.3-70b-versatile" });

export const REJECTED_PACKAGES = ["@langchain/openai"];

export async function shortTitle(ticketText: string) {
  const res = await model.invoke(`Write a five-word title for this ticket: ${ticketText}`);
  return res.content;
}

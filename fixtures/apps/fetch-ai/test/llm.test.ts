import Groq from "groq-sdk";

// A test may import an SDK the product code never uses.
export const client = new Groq();

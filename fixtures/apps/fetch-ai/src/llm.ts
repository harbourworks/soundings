export async function summarise(apiKey: string, text: string) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-x", max_tokens: 200, messages: [{ role: "user", content: text }] }),
  });
  return res.json();
}

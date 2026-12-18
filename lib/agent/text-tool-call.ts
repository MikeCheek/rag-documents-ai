// Qwen3 8B sometimes writes its next tool call as text instead of making it:
//   <tool_call> {"name": "lastminute-com__search_flights", "arguments": {...}} </tool_call>
// The local server only turns such blocks into tool calls when they come in
// the exact form it expects, so the text arrived as the answer (agent suite,
// December 18, 2026).

const BLOCK = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/iu;

/** The tool a text tool-call block names, when the text is little more than that block and the tool exists. */
export function textToolCall(text: string, toolNames: readonly string[]): string | null {
  const match = BLOCK.exec(text);
  if (!match) return null;
  // Prose around the block means the model also answered: leave it alone.
  const outside = text.replace(match[0], "").trim();
  if (outside.length > 200) return null;
  try {
    const call = JSON.parse(match[1]);
    const name = typeof call?.name === "string" ? call.name : null;
    return name && toolNames.includes(name) ? name : null;
  } catch {
    const name = /"name"\s*:\s*"([^"]+)"/u.exec(match[1])?.[1];
    return name && toolNames.includes(name) ? name : null;
  }
}

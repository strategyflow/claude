import type { LoopComplete, LoopTurn } from "@aoa-dev/sdk/loop";

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
type Msg = { role: "user" | "assistant"; content: Block[] };

/** Turns the loop's transcript into Anthropic messages: tool results ride in user turns, and same-role turns merge. */
export function toAnthropic(turns: readonly LoopTurn[]): Msg[] {
  const out: Msg[] = [];
  const push = (role: Msg["role"], blocks: Block[]) => {
    if (blocks.length === 0) return;
    const last = out.at(-1);
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const t of turns) {
    if (t.role === "user") push("user", [{ type: "text", text: t.content || "(empty)" }]);
    else if (t.role === "tool") {
      push("user", [{ type: "tool_result", tool_use_id: t.callId, content: t.content || "(no output)", ...(t.isError ? { is_error: true } : {}) }]);
    } else {
      const blocks: Block[] = [];
      if (t.text) blocks.push({ type: "text", text: t.text });
      for (const c of t.toolCalls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.args ?? {} });
      push("assistant", blocks.length ? blocks : [{ type: "text", text: "(no reply)" }]);
    }
  }
  // The API wants the conversation to start with the user.
  if (out[0]?.role === "assistant") out.unshift({ role: "user", content: [{ type: "text", text: "(start)" }] });
  return out;
}

type Reply = { content: ({ type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown } | { type: string })[]; stop_reason?: string };

/** One model turn on the Anthropic Messages API. Retries rate limits and overloads a few times. */
export function claude(o: { apiKey: string; model: string; maxTokens?: number; fetch?: typeof fetch }): LoopComplete {
  const f = o.fetch ?? fetch;
  return async ({ systemPrompt, messages, tools, signal }) => {
    const body = JSON.stringify({
      model: o.model,
      max_tokens: o.maxTokens ?? 8192,
      system: systemPrompt,
      messages: toAnthropic(messages),
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
    });
    for (let attempt = 0; ; attempt++) {
      const res = await f("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", "x-api-key": o.apiKey, "anthropic-version": "2023-06-01" },
        body,
      });
      if ((res.status === 429 || res.status === 529 || res.status >= 500) && attempt < 4) {
        await Bun.sleep(2000 * 2 ** attempt);
        continue;
      }
      if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 500)}`);
      const r = (await res.json()) as Reply;
      const text = r.content.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("\n");
      const toolCalls = r.content
        .filter((b): b is { type: "tool_use"; id: string; name: string; input: unknown } => b.type === "tool_use")
        .map((b) => ({ id: b.id, name: b.name, args: b.input }));
      return { text, ...(toolCalls.length ? { toolCalls } : {}) };
    }
  };
}

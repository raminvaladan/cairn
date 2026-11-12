// Writes the contract-suite fixtures (brief §4.1) for both adapters: `node packages/providers/fixtures/build.mjs`.
//
// Every fixture is WRITTEN FROM THE PROVIDER'S PUBLIC DOCUMENTATION, read on 2026-11-12 — none was captured from a
// live call (no key was used). Where the docs print a literal example it is copied as printed (`verbatim`); where they
// only name the fields, the response is built from those field names (`constructed`). Each file says which, and lists
// the pages. docs/PROGRESS.md (P4) lists what this leaves unproved until a real key is used.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const READ = "2026-11-12";
const PROVENANCE = "Written from the provider's public documentation; not captured from a live call.";

const A = {
  streaming: "https://platform.claude.com/docs/en/build-with-claude/streaming",
  messages: "https://platform.claude.com/docs/en/api/messages",
  working: "https://platform.claude.com/docs/en/build-with-claude/working-with-messages",
  errors: "https://platform.claude.com/docs/en/api/errors",
  stops: "https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons",
  context: "https://platform.claude.com/docs/en/build-with-claude/context-windows",
  rate: "https://platform.claude.com/docs/en/api/rate-limits",
};
const O = {
  create: "https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create",
  streaming: "https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events",
  functions: "https://developers.openai.com/api/docs/guides/function-calling",
  errors: "https://developers.openai.com/api/docs/guides/error-codes",
  rate: "https://developers.openai.com/api/docs/guides/rate-limits",
};

const SSE = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" };
const JSONH = { "content-type": "application/json" };

function write(format, name, fixture) {
  const path = join(here, format, `${name}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ provenance: PROVENANCE, readOn: READ, ...fixture }, null, 2)}\n`);
}

// ─── Anthropic ──────────────────────────────────────────────────────────────────────────────────────────────────

const aev = (name, data) => `event: ${name}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}`;

// The streaming page's text example, verbatim (event and data lines as printed).
const anthropicTextStream = [
  aev("message_start", '{"type": "message_start", "message": {"id": "msg_1nZdL29xx5MUA1yADyHTEsnR8uuvGzszyY", "type": "message", "role": "assistant", "content": [], "model": "claude-opus-5-5", "stop_reason": null, "stop_sequence": null, "usage": {"input_tokens": 25, "output_tokens": 1}}}'),
  aev("content_block_start", '{"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}'),
  aev("ping", '{"type": "ping"}'),
  aev("content_block_delta", '{"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Hello"}}'),
  aev("content_block_delta", '{"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "!"}}'),
  aev("content_block_stop", '{"type": "content_block_stop", "index": 0}'),
  aev("message_delta", '{"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence":null}, "usage": {"output_tokens": 15}}'),
  aev("message_stop", '{"type": "message_stop"}'),
];

// The streaming page's tool_use example, verbatim.
const toolText = ["Okay", ",", " let", "'s", " check", " the", " weather", " for", " San", " Francisco", ",", " CA", ":"];
const toolJson = ["", '{\\"location\\":', ' \\"San', " Francisc", "o,", ' CA\\"}'];
const anthropicToolStream = [
  aev("message_start", '{"type":"message_start","message":{"id":"msg_014p7gG3wDgGV9EUtLvnow3U","type":"message","role":"assistant","model":"claude-opus-5","stop_sequence":null,"usage":{"input_tokens":472,"output_tokens":2},"content":[],"stop_reason":null}}'),
  aev("content_block_start", '{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}'),
  aev("ping", '{"type": "ping"}'),
  ...toolText.map((t) => aev("content_block_delta", `{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(t)}}}`)),
  aev("content_block_stop", '{"type":"content_block_stop","index":0}'),
  aev("content_block_start", '{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_01T1x1fJ34qAmk2tNTrN7Up6","name":"get_weather","input":{}}}'),
  ...toolJson.map((j) => aev("content_block_delta", `{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"${j}"}}`)),
  aev("content_block_stop", '{"type":"content_block_stop","index":1}'),
  aev("message_delta", '{"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":89}}'),
  aev("message_stop", '{"type":"message_stop"}'),
];

function anthropicToolBlocks(calls, startIndex) {
  const out = [];
  calls.forEach((c, i) => {
    const index = startIndex + i;
    out.push(aev("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: c.id, name: c.name, input: {} } }));
    for (const piece of c.json) out.push(aev("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: piece } }));
    out.push(aev("content_block_stop", { type: "content_block_stop", index }));
  });
  return out;
}
const aStart = (id, input) => aev("message_start", { type: "message_start", message: { id, type: "message", role: "assistant", content: [], model: "claude-opus-5-5", stop_reason: null, stop_sequence: null, usage: { input_tokens: input, output_tokens: 1 } } });
const aEnd = (stop, out, extra = {}) => [aev("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null, ...extra }, usage: { output_tokens: out } }), aev("message_stop", { type: "message_stop" })];
const aError = (status, type, message, headers = {}, details) => ({
  status,
  headers: { ...JSONH, "request-id": "req_011CSHoEeqs5C35K2UUqR7Fy", ...headers },
  body: { type: "error", error: { type, message, ...(details ? { details } : {}) }, request_id: "req_011CSHoEeqs5C35K2UUqR7Fy" },
});

write("anthropic", "plain-text", {
  shape: "verbatim",
  docs: [A.working],
  status: 200,
  headers: { ...JSONH, "request-id": "req_018EeWyXxfu5pfWkrYcMdjWG" },
  body: { id: "msg_01XFDUDYJgAACzvnptvVoYEL", type: "message", role: "assistant", content: [{ type: "text", text: "Hello!" }], model: "claude-opus-5-5", stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 12, output_tokens: 6 } },
});
write("anthropic", "streamed-text", { shape: "verbatim", docs: [A.streaming], status: 200, headers: SSE, events: anthropicTextStream });
write("anthropic", "one-tool-call", { shape: "verbatim", docs: [A.streaming], status: 200, headers: SSE, events: anthropicToolStream });
write("anthropic", "parallel-tool-calls", {
  shape: "constructed",
  note: "Two tool_use blocks in one message, each with input_json_delta pieces, in the event order of the streaming page.",
  docs: [A.streaming, A.messages],
  status: 200,
  headers: SSE,
  events: [
    aStart("msg_01ParallelExample0000000", 480),
    ...anthropicToolBlocks(
      [
        { id: "toolu_01A", name: "get_weather", json: ["", '{"location":', ' "Paris"}'] },
        { id: "toolu_01B", name: "get_time", json: ["", '{"timezone": "Europe/Paris"}'] },
      ],
      0,
    ),
    ...aEnd("tool_use", 60),
  ],
});
write("anthropic", "invalid-tool-json", {
  shape: "constructed",
  note: "A tool_use block whose input_json_delta pieces do not form valid JSON (the docs: partial JSON is parsed at content_block_stop).",
  docs: [A.streaming],
  status: 200,
  headers: SSE,
  events: [aStart("msg_01InvalidJsonExample00000", 300), ...anthropicToolBlocks([{ id: "toolu_01C", name: "get_weather", json: ["", '{"location": "Par'] }], 0), ...aEnd("tool_use", 12)],
});
write("anthropic", "refusal", {
  shape: "constructed",
  note: 'stop_reason "refusal" with stop_details, delivered as a normal 200 (stop-reasons page; stop_details shape from the Messages reference).',
  docs: [A.stops, A.messages],
  status: 200,
  headers: SSE,
  events: [aStart("msg_01RefusalExample000000000", 40), ...aEnd("refusal", 1, { stop_details: { type: "refusal", category: "cyber", explanation: "This request was declined because it conflicts with Anthropic's Usage Policy." } })],
});
write("anthropic", "mid-stream-disconnect", {
  shape: "verbatim",
  note: "The verbatim text stream, cut by the fake provider after the first text delta (connection destroyed).",
  docs: [A.streaming],
  status: 200,
  headers: SSE,
  events: anthropicTextStream,
  delivery: { dropAfterEvents: 4 },
});
write("anthropic", "rate-limit", { shape: "constructed", note: "429 rate_limit_error with retry-after (rate-limits page names the header).", docs: [A.errors, A.rate], ...aError(429, "rate_limit_error", "Number of request tokens has exceeded your per-minute rate limit", { "retry-after": "2" }) });
write("anthropic", "quota-exhausted", {
  shape: "verbatim",
  note: "The errors page's tier spend-cap 429 (no retry-after).",
  docs: [A.errors],
  ...aError(429, "rate_limit_error", "You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your organization's API tier. You will regain access on 2026-09-01 at 00:00 UTC.", {}, { error_code: "enforced_spend_limit_reached" }),
});
write("anthropic", "invalid-key", { shape: "constructed", note: "401 authentication_error in the documented error body shape.", docs: [A.errors], ...aError(401, "authentication_error", "invalid x-api-key") });
write("anthropic", "context-too-long", { shape: "constructed", note: 'The docs give only the phrase "prompt is too long" with 400 invalid_request_error.', docs: [A.context, A.errors], ...aError(400, "invalid_request_error", "prompt is too long: 1050000 tokens > 1000000 maximum") });
write("anthropic", "empty-response", { shape: "constructed", note: "A message with no content blocks that ends normally.", docs: [A.streaming], status: 200, headers: SSE, events: [aStart("msg_01EmptyExample0000000000", 20), ...aEnd("end_turn", 0)] });

write("anthropic", "prefill-refused", {
  shape: "verbatim",
  note: "The errors page's answer to a prefilled request on Claude 4.6 and later (used by the resume fallback test, not a contract case).",
  docs: [A.errors, A.working],
  status: 400,
  headers: { ...JSONH },
  body: { type: "error", error: { type: "invalid_request_error", message: "This model does not support assistant message prefill. The conversation must end with a user message." } },
});

// ─── OpenAI-compatible ──────────────────────────────────────────────────────────────────────────────────────────

const chunk = (delta, finish = null) => `data: {"id":"chatcmpl-123","object":"chat.completion.chunk","created":1694268190,"model":"gpt-6-astra", "system_fingerprint": "fp_44709d6fcb", "choices":[{"index":0,"delta":${JSON.stringify(delta)},"logprobs":null,"finish_reason":${finish === null ? "null" : JSON.stringify(finish)}}]}`;
const usageChunk = (prompt, completion, cached = 0) =>
  `data: ${JSON.stringify({ id: "chatcmpl-123", object: "chat.completion.chunk", created: 1694268190, model: "gpt-6-astra", choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, prompt_tokens_details: { cached_tokens: cached, audio_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0 } } })}`;
const DONE = "data: [DONE]";
const toolDelta = (index, id, name, args) => ({ tool_calls: [{ index, ...(id ? { id, type: "function", function: { name, arguments: args } } : { function: { arguments: args } }) }] });
const oError = (status, message, type, code, headers = {}) => ({ status, headers: { ...JSONH, "x-request-id": "req_abc123", ...headers }, body: { error: { message, type, param: null, code } } });

// The reference's streaming example (the doc omits the middle chunks; one " there" chunk stands in for them).
const openaiTextStream = [chunk({ role: "assistant", content: "" }), chunk({ content: "Hello" }), chunk({ content: " there" }), chunk({}, "stop"), usageChunk(19, 10), DONE];

write("openai", "plain-text", {
  shape: "verbatim",
  docs: [O.create],
  status: 200,
  headers: { ...JSONH, "x-request-id": "req_abc123" },
  body: {
    id: "chatcmpl-B9MBs8CjcvOU2jLn4n570S5qMJKcT",
    object: "chat.completion",
    created: 1741569952,
    model: "gpt-6-astra",
    choices: [{ index: 0, message: { role: "assistant", content: "Hello! How can I assist you today?", refusal: null, annotations: [] }, logprobs: null, finish_reason: "stop" }],
    usage: { prompt_tokens: 19, completion_tokens: 10, total_tokens: 29, prompt_tokens_details: { cached_tokens: 0, audio_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0, audio_tokens: 0, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0 } },
    service_tier: "default",
  },
});
write("openai", "streamed-text", {
  shape: "verbatim",
  note: "The reference's chunks as printed, one middle chunk standing in for the ones it omits, and the final usage chunk built from the include_usage description (no literal example in the docs).",
  docs: [O.create, O.streaming],
  status: 200,
  headers: SSE,
  events: openaiTextStream,
});
// The function-calling guide prints the successive `delta.tool_calls` values; the chunk envelope is the reference's.
const parisArgs = ['{"', "location", '":"', "Paris", ",", " France", '"}'];
write("openai", "one-tool-call", {
  shape: "verbatim",
  note: "delta.tool_calls values as printed in the function-calling guide, in the reference's chunk envelope.",
  docs: [O.functions, O.create],
  status: 200,
  headers: SSE,
  events: [chunk({ role: "assistant", content: null }), chunk(toolDelta(0, "call_DdmO9pD3xa9XTPNJ32zg2hcA", "get_weather", "")), ...parisArgs.map((a) => chunk(toolDelta(0, null, null, a))), chunk({}, "tool_calls"), usageChunk(82, 17), DONE],
});
write("openai", "parallel-tool-calls", {
  shape: "constructed",
  note: "Two tool calls accumulated by index (function-calling guide: accumulate fragments by index).",
  docs: [O.functions, O.create],
  status: 200,
  headers: SSE,
  events: [
    chunk({ role: "assistant", content: null }),
    chunk(toolDelta(0, "call_A1", "get_weather", "")),
    chunk(toolDelta(0, null, null, '{"location":')),
    chunk(toolDelta(1, "call_B2", "get_time", "")),
    chunk(toolDelta(0, null, null, '"Paris"}')),
    chunk(toolDelta(1, null, null, '{"timezone":"Europe/Paris"}')),
    chunk({}, "tool_calls"),
    usageChunk(90, 30),
    DONE,
  ],
});
write("openai", "invalid-tool-json", {
  shape: "constructed",
  note: 'The guide warns "the model does not always generate valid JSON"; arguments that stop half-way.',
  docs: [O.functions],
  status: 200,
  headers: SSE,
  events: [chunk({ role: "assistant", content: null }), chunk(toolDelta(0, "call_C3", "get_weather", "")), chunk(toolDelta(0, null, null, '{"location": "Par')), chunk({}, "tool_calls"), usageChunk(70, 8), DONE],
});
write("openai", "refusal", {
  shape: "constructed",
  note: "delta.refusal is a documented chunk field; the docs show no literal streamed refusal.",
  docs: [O.streaming, O.create],
  status: 200,
  headers: SSE,
  events: [chunk({ role: "assistant", content: null, refusal: "" }), chunk({ refusal: "I'm sorry, I can't help with that." }), chunk({}, "stop"), usageChunk(30, 9), DONE],
});
write("openai", "mid-stream-disconnect", {
  shape: "verbatim",
  note: "The streamed-text chunks, cut by the fake provider after the second chunk (connection destroyed).",
  docs: [O.create],
  status: 200,
  headers: SSE,
  events: openaiTextStream,
  delivery: { dropAfterEvents: 2 },
});
write("openai", "rate-limit", {
  shape: "constructed",
  note: 'Status, the "Rate limit reached for requests" case and Retry-After from the error-codes and rate-limits guides; the body from the error object\'s documented fields.',
  docs: [O.errors, O.rate],
  ...oError(429, "Rate limit reached for requests", "requests", "rate_limit_exceeded", { "retry-after": "2" }),
});
write("openai", "quota-exhausted", {
  shape: "constructed",
  note: "Code credit_balance_exhausted with type insufficient_quota (error-codes guide).",
  docs: [O.errors],
  ...oError(429, "Your organization has no prepaid credits remaining.", "insufficient_quota", "credit_balance_exhausted"),
});
write("openai", "invalid-key", { shape: "constructed", note: '401 "Incorrect API key provided" (error-codes guide).', docs: [O.errors], ...oError(401, "Incorrect API key provided: sk-abc***xyz.", "invalid_request_error", "invalid_api_key") });
write("openai", "context-too-long", {
  shape: "constructed",
  note: "NOT in today's docs: the code context_length_exceeded is the de-facto convention of OpenAI-compatible servers. Unproved until a real key is used.",
  docs: [O.errors],
  ...oError(400, "This model's maximum context length is 1050000 tokens. However, your messages resulted in 1100000 tokens.", "invalid_request_error", "context_length_exceeded"),
});
write("openai", "empty-response", { shape: "constructed", note: "A role chunk, a stop, usage and [DONE], with no content.", docs: [O.create], status: 200, headers: SSE, events: [chunk({ role: "assistant", content: "" }), chunk({}, "stop"), usageChunk(12, 0), DONE] });

console.log("fixtures written");

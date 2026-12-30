import { afterEach, describe, expect, it, vi } from "vitest";

import { createOpenAIWebSearchAdapter } from "../src/web-search-openai.js";

const RESULTS = [
  {
    title: "Previous releases",
    url: "https://nodejs.org/en/about/previous-releases",
    snippet: "26.x is LTS.",
  },
  { title: "Made up", url: "https://nodejs.org/en/does-not-exist", snippet: "Invented." },
  { title: "Download", url: "https://nodejs.org/en/download", snippet: "v26.15.1 is LTS." },
];

// The events a search on the ChatGPT endpoint sent on 2026-12-30, without the fields nobody reads.
const EVENTS = [
  { type: "response.created", response: { status: "in_progress" } },
  {
    type: "response.output_item.done",
    item: {
      type: "web_search_call",
      status: "completed",
      action: {
        type: "search",
        query: "latest Node.js LTS",
        sources: [
          { type: "url", url: "https://nodejs.org/en/about/previous-releases" },
          { type: "url", url: "https://nodejs.org/en/download" },
        ],
      },
    },
  },
  {
    type: "response.output_item.done",
    item: {
      type: "message",
      role: "assistant",
      content: [
        { type: "output_text", annotations: [], text: JSON.stringify({ results: RESULTS }) },
      ],
    },
  },
  { type: "response.completed", response: { status: "completed" } },
];

const streamOf = (events: readonly { type: string }[]) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");

function answering(body: string, status = 200) {
  return vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));
}

afterEach(() => vi.unstubAllEnvs());

describe("createOpenAIWebSearchAdapter", () => {
  it("answers with what the search found, without an address it did not report", async () => {
    const fetchImpl = answering(streamOf(EVENTS));
    const search = createOpenAIWebSearchAdapter({ model: "gpt-6-luna", fetchImpl });
    expect(await search("latest Node.js LTS", 5)).toEqual([RESULTS[0], RESULTS[2]]);
    expect(await search("latest Node.js LTS", 1)).toEqual([RESULTS[0]]);
  });

  it("asks the endpoint it was given, and signs only with a key it was given", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-env");
    const fetchImpl = answering(streamOf(EVENTS));
    const baseUrl = "https://chatgpt.com/backend-api/codex/";
    await createOpenAIWebSearchAdapter({ model: "gpt-6-luna", baseUrl, fetchImpl })("q", 5);
    await createOpenAIWebSearchAdapter({ model: "gpt-6-luna", apiKey: "sk-own", fetchImpl })(
      "q",
      5,
    );
    const [plan, key] = fetchImpl.mock.calls.map(([url, init]) => ({
      url,
      headers: init?.headers,
    }));
    expect(plan?.url).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(plan?.headers).not.toHaveProperty("Authorization");
    expect(key?.url).toBe("https://api.openai.com/v1/responses");
    expect(key?.headers).toHaveProperty("Authorization", "Bearer sk-own");
  });

  it("fails when the endpoint refuses or the answer stops halfway", async () => {
    const refused = createOpenAIWebSearchAdapter({ model: "m", fetchImpl: answering("", 429) });
    await expect(refused("q", 5)).rejects.toThrow("openai_search_failed: HTTP 429");
    const cut = answering(streamOf(EVENTS.slice(0, 3)));
    await expect(
      createOpenAIWebSearchAdapter({ model: "m", fetchImpl: cut })("q", 5),
    ).rejects.toThrow("did not complete");
  });

  it("needs a key or a fetch that signs in", () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(() => createOpenAIWebSearchAdapter({ model: "gpt-6-luna" })).toThrow("OPENAI_API_KEY");
  });
});

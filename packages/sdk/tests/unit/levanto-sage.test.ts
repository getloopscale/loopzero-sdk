/**
 * Levanto's Sage `POST /decide`: `sortLevantoItems`, `tagLevantoContent`, and the yes/no, choice
 * and score questions about an image that `evaluateNativeDecision` sends there for
 * `provider: "levanto"`. Each response below was recorded from `levanto-sage-2` on 2026-12-07,
 * against requests of the same shape (`https://docs.levanto.ai/decision-model/sort.md`,
 * `tags.md`, `images.md`); the image was a 64 x 64 red PNG.
 */

import { describe, expect, it } from "vitest";

import { DecisionRequestError } from "../../src/decision-evaluation.js";
import { sortLevantoItems, tagLevantoContent } from "../../src/levanto-sage.js";
import { evaluateNativeDecision, evaluateNativeDecisions } from "../../src/native-decision.js";
import {
  NativeDecisionError,
  NativeUnsupportedQuestionError,
} from "../../src/native-decision-errors.js";
import type {
  BooleanDecisionQuestion,
  ChoiceDecisionQuestion,
  ScoreDecisionQuestion,
} from "../../src/types/decision.js";
import type { NativeDecisionOptions } from "../../src/types/native-decision.js";
import { dataUrl, pngHeader } from "../helpers/image-headers.js";
import { jsonResponse, rejectionOf, scriptedFetch } from "../helpers/scripted-fetch.js";

const KEY = "lv_live_example_not_real";
const IMAGE = dataUrl("image/png", pngHeader(64, 64));
const ENDPOINT = "https://api.levanto.ai/decide";

const usage = (input: number, image: number) => ({
  billed_input_tokens: input + image,
  rendered_tokens: input,
  image_count: image > 0 ? 1 : 0,
  image_tokens: image,
  input_tokens: input,
  output_tokens: 0,
});
const meta = (input: number, image = 0) => ({
  model: "levanto-sage-2",
  latency_ms: 100,
  question_count: 1,
  usage: usage(input, image),
  reasoning: null,
});

const SORT_RESPONSE = {
  id: "q",
  kind: "sort",
  result: { sorted: ["db_down", "typo"], confidence: 0.8591 },
  meta: meta(384),
  grounding_meta: null,
};
const TAGS_RESPONSE = {
  id: "q",
  kind: "tags",
  result: {
    tags: [
      { id: "spam", probability: 0.00045077110026971054, applies: false },
      { id: "promotion", probability: 0.9999999499697375, applies: true },
    ],
  },
  meta: meta(213),
  grounding_meta: null,
};
const YESNO_RESPONSE = {
  id: "q",
  kind: "yesno",
  result: { answer: "yes", probability: 0.9991530534825475 },
  meta: meta(78, 65),
  grounding_meta: null,
};
const CHOICE_RESPONSE = {
  id: "q",
  kind: "choice",
  result: {
    chosen: "red",
    probability: 0.9999019815372956,
    probabilities: [
      { option: "red", probability: 0.9999019815372956 },
      { option: "green", probability: 4.5677667869769596e-5 },
      { option: "blue", probability: 5.2340794834693624e-5 },
    ],
  },
  meta: meta(82, 65),
  grounding_meta: null,
};
const SCALE_RESPONSE = {
  id: "q",
  kind: "scale",
  result: {
    expectation: 1.8169145899339543,
    probabilities: [
      { level: 1, probability: 0.4877670038010177 },
      { level: 2, probability: 0.2075514024640102 },
      { level: 3, probability: 0.3046815937349721 },
    ],
    confidence: 0.05459299908889992,
  },
  meta: meta(85, 65),
  grounding_meta: null,
};

const ITEMS = {
  typo: "Spelling mistake on the FAQ page.",
  db_down: "Primary production database is unreachable.",
};
const TAGS = {
  spam: "spam: unsolicited bulk posting",
  promotion: "promotion: advertises a service",
};
const POST = "Post in a musicians' forum: I run a small studio, first month half price, DM me.";

const IS_RED: BooleanDecisionQuestion = { kind: "boolean", question: "Is the image mostly red?" };
const COLOUR: ChoiceDecisionQuestion = {
  kind: "choice",
  question: "What colour is the image?",
  options: ["red", "green", "blue"],
};
const SATURATION: ScoreDecisionQuestion = {
  kind: "score",
  question: "How saturated is the colour?",
  min: 1,
  max: 3,
  integer: true,
};

function levanto(fetch: typeof globalThis.fetch, extra: Partial<NativeDecisionOptions> = {}) {
  return { provider: "levanto", apiKey: KEY, fetch, images: [IMAGE], ...extra } as const;
}

describe("sortLevantoItems", () => {
  it("posts the items as a list and the order wanted as a sort question", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(SORT_RESPONSE));

    await sortLevantoItems(
      { instructions: "Most urgent first.", items: ITEMS },
      { apiKey: KEY, fetch },
    );

    expect(sent[0]?.url).toBe(ENDPOINT);
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toEqual({
      content: {
        kind: "list",
        value: [
          { id: "typo", content: ITEMS.typo },
          { id: "db_down", content: ITEMS.db_down },
        ],
      },
      question: { id: "q", kind: "sort", instructions: "Most urgent first." },
    });
  });

  it("answers the order, its confidence, the model and the billed tokens", async () => {
    const { fetch } = scriptedFetch(jsonResponse(SORT_RESPONSE));

    const result = await sortLevantoItems(
      { instructions: "Most urgent first.", items: ITEMS },
      { apiKey: KEY, fetch },
    );

    expect(result).toEqual({
      order: ["db_down", "typo"],
      confidence: 0.8591,
      model: "levanto-sage-2",
      usage: { inputTokens: 384, outputTokens: 0 },
    });
  });

  it("sends /decide to the root of a baseUrl that ends in the System One prefix", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(SORT_RESPONSE));

    await sortLevantoItems(
      { instructions: "Most urgent first.", items: ITEMS },
      { apiKey: KEY, fetch, baseUrl: "https://sage.levanto.ai/v1/" },
    );

    expect(sent[0]?.url).toBe("https://sage.levanto.ai/decide");
  });

  it("refuses an order that leaves out an item as a malformed answer", async () => {
    const answer = { ...SORT_RESPONSE, result: { sorted: ["db_down"], confidence: 0.9 } };
    const { fetch } = scriptedFetch(jsonResponse(answer));

    const error = await rejectionOf(
      sortLevantoItems(
        { instructions: "Most urgent first.", items: ITEMS },
        { apiKey: KEY, fetch },
      ),
    );

    expect(error).toBeInstanceOf(NativeDecisionError);
    expect(error).toMatchObject({ provider: "levanto", reason: "invalid_response" });
  });

  it("refuses a list of one item before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(SORT_RESPONSE));

    const error = await rejectionOf(
      sortLevantoItems(
        { instructions: "Most urgent first.", items: { only: "x" } },
        { apiKey: KEY, fetch },
      ),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain("2 to 120");
    expect(sent).toHaveLength(0);
  });
});

describe("tagLevantoContent", () => {
  it("posts the text as content and each tag with the name Sage reads", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(TAGS_RESPONSE));

    await tagLevantoContent(
      { instructions: "Tag the moderation issues.", content: POST, tags: TAGS },
      { apiKey: KEY, fetch },
    );

    expect(sent[0]?.body).toEqual({
      content: POST,
      question: {
        id: "q",
        kind: "tags",
        instructions: "Tag the moderation issues.",
        tags: [
          { id: "spam", name: TAGS.spam },
          { id: "promotion", name: TAGS.promotion },
        ],
      },
    });
  });

  it("answers one verdict per tag", async () => {
    const { fetch } = scriptedFetch(jsonResponse(TAGS_RESPONSE));

    const result = await tagLevantoContent({ content: POST, tags: TAGS }, { apiKey: KEY, fetch });

    expect(result.tags).toEqual({
      spam: { probability: 0.00045077110026971054, applies: false },
      promotion: { probability: 0.9999999499697375, applies: true },
    });
    expect(result.usage).toEqual({ inputTokens: 213, outputTokens: 0 });
  });

  it("sends an image with its text as image content, and tag ids alone when given as an array", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(TAGS_RESPONSE));

    await tagLevantoContent(
      { image: IMAGE, content: "A product photo.", tags: ["spam", "promotion"] },
      { apiKey: KEY, fetch },
    );

    expect(sent[0]?.body).toEqual({
      content: { kind: "image", media: IMAGE, text: "A product photo." },
      question: { id: "q", kind: "tags", tags: [{ id: "spam" }, { id: "promotion" }] },
    });
  });

  it("refuses an answer with a verdict for a tag that was not sent", async () => {
    const tags = [TAGS_RESPONSE.result.tags[0], { id: "other", probability: 0.5, applies: null }];
    const { fetch } = scriptedFetch(jsonResponse({ ...TAGS_RESPONSE, result: { tags } }));

    const error = await rejectionOf(
      tagLevantoContent({ content: POST, tags: TAGS }, { apiKey: KEY, fetch }),
    );

    expect(error).toMatchObject({ provider: "levanto", reason: "invalid_response" });
  });

  it("refuses a question with neither content nor image before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(TAGS_RESPONSE));

    const error = await rejectionOf(tagLevantoContent({ tags: TAGS }, { apiKey: KEY, fetch }));

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });

  it("refuses an image over Sage's 8192-pixel longest edge before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(TAGS_RESPONSE));
    const image = dataUrl("image/png", pngHeader(8193, 10));

    const error = await rejectionOf(
      tagLevantoContent({ image, tags: TAGS }, { apiKey: KEY, fetch }),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect((error as Error).message).toContain("8192");
    expect(sent).toHaveLength(0);
  });
});

describe("evaluateNativeDecision: Levanto with an image", () => {
  it("asks a boolean as a yes/no about the image, with the context as its text", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(YESNO_RESPONSE));

    const result = await evaluateNativeDecision(
      { ...IS_RED, context: "A product photo sent with a ticket." },
      levanto(fetch),
    );

    expect(sent[0]?.url).toBe(ENDPOINT);
    expect(sent[0]?.body).toEqual({
      content: { kind: "image", media: IMAGE, text: "A product photo sent with a ticket." },
      question: { id: "q", kind: "yesno", instructions: IS_RED.question },
    });
    expect(result).toMatchObject({
      provider: "levanto",
      kind: "boolean",
      value: true,
      model: "levanto-sage-2",
      estimate: { kind: "boolean", probabilityTrue: 0.9991530534825475 },
      usage: { inputTokens: 143, outputTokens: 0 },
      booleanThreshold: 0.5,
    });
  });

  it("asks a choice with each option and answers the one Sage chose", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(CHOICE_RESPONSE));

    const result = await evaluateNativeDecision(COLOUR, levanto(fetch));

    expect((sent[0]?.body.question as Record<string, unknown>).options).toEqual([
      { option: "red", description: null },
      { option: "green", description: null },
      { option: "blue", description: null },
    ]);
    expect(result.value).toBe("red");
    expect(result.estimate).toMatchObject({ kind: "choice" });
  });

  it("answers the most probable option when Sage finds the choice too close to call", async () => {
    const answer = { ...CHOICE_RESPONSE, result: { ...CHOICE_RESPONSE.result, chosen: null } };
    const { fetch } = scriptedFetch(jsonResponse(answer));

    const result = await evaluateNativeDecision(COLOUR, levanto(fetch));

    expect(result.value).toBe("red");
  });

  it("asks a score on its whole-number levels and reads Sage's expectation as the position", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(SCALE_RESPONSE));

    const result = await evaluateNativeDecision(SATURATION, levanto(fetch));

    expect((sent[0]?.body.question as Record<string, unknown>).levels).toEqual([
      { level: 1 },
      { level: 2 },
      { level: 3 },
    ]);
    expect(result.value).toBe(2);
    expect(result.estimate).toEqual({
      kind: "score",
      position: 1.8169145899339543 - 1,
      probabilities: [0.4877670038010177, 0.2075514024640102, 0.3046815937349721],
      confidence: 0.05459299908889992,
    });
  });

  it("refuses a choice of more than 20 options about an image before any request", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(CHOICE_RESPONSE));
    const options = Array.from({ length: 21 }, (_, i) => `option_${i}`);

    const error = await rejectionOf(evaluateNativeDecision({ ...COLOUR, options }, levanto(fetch)));

    expect(error).toBeInstanceOf(NativeUnsupportedQuestionError);
    expect(error).toMatchObject({ provider: "levanto", reason: "too_many_options" });
    expect(sent).toHaveLength(0);
  });

  it("refuses a model /decide does not answer with", async () => {
    const { fetch, sent } = scriptedFetch(jsonResponse(YESNO_RESPONSE));

    const error = await rejectionOf(
      evaluateNativeDecision(IS_RED, levanto(fetch, { model: "levanto-sage-1" })),
    );

    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(sent).toHaveLength(0);
  });

  it("asks each question of a batch in its own request", async () => {
    const { fetch, sent } = scriptedFetch(
      jsonResponse(YESNO_RESPONSE),
      jsonResponse(SCALE_RESPONSE),
    );

    const outcomes = await evaluateNativeDecisions([IS_RED, SATURATION], {
      ...levanto(fetch),
      concurrency: 1,
    });

    expect(sent).toHaveLength(2);
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect(outcomes[1]).toMatchObject({ ok: true, result: { kind: "score", value: 2 } });
  });

  it("fails a batch question alone when its answer is malformed", async () => {
    const broken = { ...SCALE_RESPONSE, result: { ...SCALE_RESPONSE.result, expectation: 9 } };
    const { fetch } = scriptedFetch(jsonResponse(YESNO_RESPONSE), jsonResponse(broken));

    const outcomes = await evaluateNativeDecisions([IS_RED, SATURATION], {
      ...levanto(fetch),
      concurrency: 1,
    });

    expect(outcomes[0]?.ok).toBe(true);
    expect(outcomes[1]).toMatchObject({ ok: false, error: { reason: "invalid_response" } });
  });
});

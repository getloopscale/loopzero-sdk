/**
 * The decision wires that are not System One, as translations to and from it: a request is planned
 * as System One questions (`system-one-codec.ts`), turned into the provider's body here, and the
 * provider's answers are turned back into a System One body, so one reader checks every provider's
 * answers the same way.
 *
 * - OpenAI Decisions (`POST /v1/decisions`), also served by the Vercel AI Gateway: questions are an
 *   array with a `name`, a boolean is a `predicate`, a choice lists `choices`, a score lists
 *   `levels`, and the answers come back as an array. Source:
 *   https://developers.openai.com/api/reference/go/resources/decisions/index.md, read 2026-12-20.
 * - Google Decisions (Gemini API `POST /v1beta/decisions`, Vertex AI `/v1beta1/.../decisions`): the
 *   System One question vocabulary, with the state as `input` blocks, no `model` echoed, and usage as
 *   `total_input_tokens`. Sources: Google's Gemini Decisions docs, the Gemini Decision 2
 *   announcement (https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)
 *   and the AI SDK's Google provider, read 2026-12-20.
 *
 * Internal module, not part of the public API.
 */

/** One state as System One sends it: text, or a JSON object. */
export type WireState = string | Record<string, unknown>;

/** A base64 `data:` URL split into its media type and data. */
export interface InlineImage {
  mediaType: string;
  base64: string;
}

/** Split a whole base64 `data:` URL (already checked against the provider's pattern). */
export function inlineImage(dataUrl: string): InlineImage {
  const comma = dataUrl.indexOf(",");
  return {
    mediaType: dataUrl.slice("data:".length, dataUrl.indexOf(";")),
    base64: dataUrl.slice(comma + 1),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/* ─── OpenAI Decisions ─── */

function openAiQuestion(name: string, wire: Record<string, unknown>): Record<string, unknown> {
  const instructions = wire.instructions as string;
  if (wire.type === "noul") return { type: "predicate", name, instructions };
  if (wire.type === "choice") {
    const criteria = wire.criteria as Record<string, string | null>;
    const choices = Object.entries(criteria).map(([value, description]) =>
      description === null ? { value } : { value, description },
    );
    return { type: "choice", name, instructions, choices };
  }
  const levels = (wire.criteria as string[]).map((description, index) => ({
    label: String(index),
    description,
  }));
  return { type: "score", name, instructions, levels };
}

function openAiInput(state: WireState, images: readonly string[] | undefined): unknown {
  if (images === undefined && typeof state === "string") return state;
  const content: Record<string, unknown>[] = [];
  if (typeof state === "string") {
    if (state.length > 0) content.push({ type: "input_text", text: state });
  } else {
    content.push({ type: "input_json", data: state });
  }
  for (const url of images ?? []) content.push({ type: "input_image", image_url: url });
  return [{ role: "user", content }];
}

/** The OpenAI Decisions body for one state and its System One questions. */
export function openAiDecisionsBody(input: {
  model: string;
  state: WireState;
  questions: Record<string, Record<string, unknown>>;
  images?: readonly string[];
}): Record<string, unknown> {
  return {
    model: input.model,
    input: openAiInput(input.state, input.images),
    questions: Object.entries(input.questions).map(([name, wire]) => openAiQuestion(name, wire)),
  };
}

function distribution(raw: unknown, key: "value" | "label"): Record<string, unknown> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const entries: [string, unknown][] = [];
  for (const item of raw) {
    if (!isRecord(item)) return undefined;
    entries.push([String(item[key]), item.probability]);
  }
  return Object.fromEntries(entries);
}

function openAiAnswer(raw: Record<string, unknown>): Record<string, unknown> {
  const { type, confidence } = raw;
  const sure = confidence === undefined ? {} : { confidence };
  if (type === "refusal") return { type: "refusal" };
  if (type === "predicate") return { type: "noul", noul: raw.probability };
  if (type === "choice") {
    return {
      type: "choice",
      choice: raw.choice,
      probabilities: distribution(raw.probabilities, "value"),
      ...sure,
    };
  }
  if (type === "score") {
    return {
      type: "score",
      score: raw.score,
      probabilities: distribution(raw.probabilities, "label"),
      ...sure,
    };
  }
  return { type };
}

/**
 * An OpenAI Decisions body as a System One body. Answers are matched by `name`; an answer with no
 * name, or one named twice, is left out, so the reader reports the question as unanswered.
 */
export function fromOpenAiDecisions(payload: unknown): unknown {
  if (!isRecord(payload) || !Array.isArray(payload.answers)) return payload;
  const answers: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (const raw of payload.answers) {
    if (!isRecord(raw) || typeof raw.name !== "string") continue;
    if (seen.has(raw.name)) {
      delete answers[raw.name];
      continue;
    }
    seen.add(raw.name);
    answers[raw.name] = openAiAnswer(raw);
  }
  return { model: payload.model, answers, usage: payload.usage };
}

/* ─── Google Decisions ─── */

/** The Google Decisions body for one state and its System One questions. */
export function googleDecisionsBody(input: {
  model: string;
  state: WireState;
  questions: Record<string, Record<string, unknown>>;
  images?: readonly string[];
}): Record<string, unknown> {
  const text = typeof input.state === "string" ? input.state : JSON.stringify(input.state, null, 2);
  const blocks: Record<string, unknown>[] = text.length > 0 ? [{ type: "text", text }] : [];
  for (const url of input.images ?? []) {
    const { mediaType, base64 } = inlineImage(url);
    blocks.push({ type: "image", mime_type: mediaType, data: base64 });
  }
  return { model: input.model, input: blocks, questions: input.questions };
}

/**
 * A Google Decisions body as a System One body: the model is the one asked for (Google echoes
 * none), the usage is renamed, and a request blocked for safety (`prompt_feedback.block_reason`)
 * refuses every question.
 */
export function fromGoogleDecisions(
  payload: unknown,
  model: string,
  names: readonly string[],
): unknown {
  if (!isRecord(payload)) return payload;
  const usage = isRecord(payload.usage)
    ? {
        input_tokens: payload.usage.total_input_tokens,
        output_tokens: payload.usage.total_output_tokens,
      }
    : payload.usage;
  const feedback = payload.prompt_feedback;
  if (isRecord(feedback) && typeof feedback.block_reason === "string") {
    const refused = Object.fromEntries(names.map((name) => [name, { type: "refusal" }]));
    return { model, answers: refused, usage };
  }
  return { model, answers: payload.answers, usage };
}

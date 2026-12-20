/**
 * Yes/no, choice and score questions about an image, for `evaluateNativeDecision` with
 * `provider: "levanto"`: Levanto's System One endpoint takes no image, so these go one question a
 * request to Sage's `/decide` with the image as content and the question's `context` as its text.
 * The answer has the same shape as a System One answer, built by the same `systemOneAnswer`.
 *
 * Source: https://docs.levanto.ai/decision-model/images.md, read 2026-12-07.
 *
 * Internal module, not part of the public API.
 */

import { DecisionRequestError } from "../../decision-evaluation.js";
import { NativeUnsupportedQuestionError } from "../../native-decision-errors.js";
import type { DecisionQuestion } from "../../types/decision.js";
import { choiceLabels, decisionRequestProblem } from "./decision-contract.js";
import { readSageDecision, SAGE_LIMITS, sageDecisionQuestion, sageKind } from "./sage-codec.js";
import { askSage, type SageCall } from "./sage-run.js";
import {
  planSystemOneQuestion,
  type SystemOneDialect,
  systemOneAnswer,
} from "./system-one-codec.js";
import type { SystemOneAnswer } from "./system-one-run.js";
import { systemOneFailure } from "./system-one-transport.js";

/** Check `question` as Levanto's System One limits and Sage's image limits do, before any request. */
function checkQuestion(
  question: DecisionQuestion,
  dialect: SystemOneDialect,
): asserts question is Exclude<DecisionQuestion, { kind: "box" }> {
  const problem = decisionRequestProblem(question);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const plan = planSystemOneQuestion(question, dialect);
  if (!plan.ok) throw new NativeUnsupportedQuestionError("levanto", plan.unsupported, plan.detail);
  if (
    question.kind === "choice" &&
    choiceLabels(question).length > SAGE_LIMITS.imageChoiceOptions
  ) {
    const detail = `with an image, Levanto takes at most ${SAGE_LIMITS.imageChoiceOptions} options, since each costs its own pass over the image`;
    throw new NativeUnsupportedQuestionError("levanto", "too_many_options", detail);
  }
}

function contextText(context: DecisionQuestion["context"]): string | undefined {
  if (context === undefined) return undefined;
  return typeof context === "string" ? context : JSON.stringify(context, null, 2);
}

/** Answer one question about `image` through `/decide`, as a System One answer. */
export async function answerSageImageQuestion(args: {
  call: SageCall;
  question: DecisionQuestion;
  image: string;
  dialect: SystemOneDialect;
  booleanThreshold: number;
}): Promise<SystemOneAnswer> {
  const { call, question, image, dialect, booleanThreshold } = args;
  checkQuestion(question, dialect);
  const text = contextText(question.context);
  const content = { kind: "image" as const, media: image, ...(text !== undefined ? { text } : {}) };
  const { value: read, meta } = await askSage(
    call,
    { content, question: sageDecisionQuestion(question), kind: sageKind(question) },
    (result) => readSageDecision(result, question),
  );
  if (meta.usage === undefined) {
    const detail = "meta.usage is missing, and a decision result reports the tokens billed";
    throw systemOneFailure(call, { reason: "invalid_response", detail });
  }
  const { displayName } = dialect;
  const answer = systemOneAnswer({ question, read, booleanThreshold, displayName });
  return {
    kind: question.kind,
    ...answer,
    model: meta.model,
    usage: meta.usage,
    ...(question.kind === "boolean" ? { booleanThreshold } : {}),
  };
}

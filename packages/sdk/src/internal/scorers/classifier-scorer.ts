/**
 * `Scorers.classifier`: score one question of a classifier as a number from 0 to 1.
 */

import type {
  Classifier,
  ClassifierAnswer,
  ClassifierQuestion,
  ClassifierQuestions,
} from "../../classifier.js";
import { ConfigurationError } from "../../errors.js";
import type { DecisionContext } from "../../types/decision.js";
import type { NamedScorer, Score, ScoreContext } from "../../types/eval.js";

/** Options of `Scorers.classifier`. @public */
export interface ClassifierScorerOptions<QS extends ClassifierQuestions> {
  classifier: Classifier<QS>;
  /** The question whose answer is the score. */
  question: Extract<keyof QS, string>;
  /**
   * For a choice question, the labels that score 1; every other label scores 0. Required for a
   * choice, refused for the other kinds.
   */
  passing?: readonly string[];
  /** What the classifier reads. Default `{ input, output, expected }` of the row. */
  state?: (output: string, expected: unknown, context: ScoreContext | undefined) => DecisionContext;
}

function defaultState(output: string, expected: unknown, context: ScoreContext | undefined) {
  return {
    input: context?.input ?? null,
    output,
    expected: expected === undefined ? null : (expected as DecisionContext),
  };
}

function scoreOf(
  question: ClassifierQuestion,
  answer: ClassifierAnswer,
  passing: ReadonlySet<string>,
): Score {
  if (answer.type === "refusal") return { score: 0, reason: `refused: ${answer.reason}` };
  const { value, reason } = answer;
  if (question.kind === "boolean") return { score: value === true ? 1 : 0, reason };
  if (question.kind === "choice") {
    return { score: passing.has(String(value)) ? 1 : 0, reason: `${String(value)}: ${reason}` };
  }
  if (question.kind === "box") return { score: 0, reason: "a box answer has no score" };
  return { score: ((value as number) - question.min) / (question.max - question.min), reason };
}

/** @internal */
export function classifierScorer<QS extends ClassifierQuestions>(
  opts: ClassifierScorerOptions<QS>,
): NamedScorer {
  const question = opts.classifier.questions[opts.question];
  if (question === undefined) {
    throw new ConfigurationError(
      `Scorers.classifier: classifier "${opts.classifier.id}" has no question "${opts.question}".`,
      { code: "invalid_scorer_options" },
    );
  }
  if (question.kind === "box") {
    throw new ConfigurationError(
      `Scorers.classifier: question "${opts.question}" is a box, which has no score.`,
      { code: "invalid_scorer_options" },
    );
  }
  if ((question.kind === "choice") !== (opts.passing !== undefined)) {
    throw new ConfigurationError(
      question.kind === "choice"
        ? `Scorers.classifier: question "${opts.question}" is a choice, so \`passing\` must name the labels that score 1.`
        : `Scorers.classifier: \`passing\` applies to a choice question, and "${opts.question}" is a ${question.kind}.`,
      { code: "invalid_scorer_options" },
    );
  }
  const passing = new Set(opts.passing ?? []);
  const pick = opts.state ?? defaultState;
  return {
    name: `classifier-${opts.classifier.id}-${opts.question}`,
    score: async (output, expected, context) => {
      const { answers } = await opts.classifier.decide({ state: pick(output, expected, context) });
      return scoreOf(question, answers[opts.question] as ClassifierAnswer, passing);
    },
  };
}

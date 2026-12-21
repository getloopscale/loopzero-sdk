/**
 * Typed decisions, public from the `loopzero-sdk/decision` sub-path.
 *
 * `evaluateDecision` and the `decision_evaluate` tool answer a typed question with any chat model.
 * The other backends answer the same kinds of question with a dedicated model: a local ONNX
 * classifier (`decide`), a `/rerank` server, Liquid AI's d1 models, the native decision providers
 * and Levanto's Sage. They live here and not on the root entry because they are most of the root
 * bundle's size and only a decision caller needs them (getloopscale/loopzero-sdk#10).
 *
 * `Classifier` asks a named set of these questions about one state, answered by a chat model, a native
 * decision model or Liquid, and
 * `ClassifierProcessor` turns one into an input or output guardrail.
 *
 * `AgentOptions.decisions`, which adds `decision_evaluate` to an agent, stays on the root entry, and
 * so does its settings type `DecisionModelSettings`.
 */

export {
  Classifier,
  type ClassifierAnswer,
  type ClassifierAnswers,
  ClassifierBackend,
  type ClassifierBackendOutcome,
  type ClassifierDecideOptions,
  ClassifierError,
  type ClassifierFailure,
  type ClassifierOptions,
  type ClassifierQuestion,
  type ClassifierQuestions,
  type ClassifierResult,
  type ClassifierUsage,
  type ClassifierValue,
} from "./classifier.js";
export {
  ClassifierProcessor,
  type ClassifierProcessorContext,
  type ClassifierProcessorDecision,
  type ClassifierProcessorOptions,
  type ClassifierProcessorOutcome,
  type ClassifierProcessorPhase,
} from "./classifier-processor.js";
export {
  type DecideOptions,
  type Decision,
  DecisionChecksumError,
  type DecisionSession,
  type DecisionTokens,
  decide,
} from "./decide.js";
export {
  DecisionEvaluateTool,
  type DecisionEvaluateToolOptions,
} from "./decision-evaluate-tool.js";
export {
  DecisionAnswerError,
  type DecisionBatchOutcome,
  type DecisionError,
  DecisionRequestError,
  DecisionRunError,
  evaluateDecision,
  evaluateDecisions,
} from "./decision-evaluation.js";
export { sortLevantoItems, tagLevantoContent } from "./levanto-sage.js";
export {
  estimateLiquidNumber,
  evaluateLiquidDecision,
  evaluateLiquidDecisions,
  type LiquidDecisionBatchOutcome,
} from "./liquid-decision.js";
export {
  LiquidDecisionError,
  type LiquidDecisionErrorKind,
  type LiquidDecisionFailure,
  LiquidUnsupportedQuestionError,
} from "./liquid-decision-errors.js";
export {
  evaluateNativeDecision,
  evaluateNativeDecisions,
  type NativeDecisionBatchOutcome,
} from "./native-decision.js";
export {
  NativeDecisionError,
  type NativeDecisionErrorKind,
  type NativeDecisionFailure,
  NativeUnsupportedQuestionError,
} from "./native-decision-errors.js";
export {
  evaluateRerankDecision,
  RerankBackendError,
  type RerankDecisionError,
  RerankUnsupportedQuestionError,
} from "./rerank-decision.js";
export type {
  BooleanDecisionQuestion,
  ChoiceDecisionQuestion,
  DecisionConfidence,
  DecisionConfidenceUnavailableReason,
  DecisionContext,
  DecisionKind,
  DecisionModelSettings,
  DecisionQuestion,
  DecisionQuestionBase,
  DecisionResult,
  DecisionUsage,
  DecisionValue,
  DecisionViolation,
  DecisionViolationKind,
  EvaluateDecisionOptions,
  EvaluateDecisionsOptions,
  ScoreDecisionQuestion,
} from "./types/decision.js";
export type {
  LevantoSageOptions,
  LevantoSortQuestion,
  LevantoSortResult,
  LevantoTagsQuestion,
  LevantoTagsResult,
  LevantoTagVerdict,
} from "./types/levanto-sage.js";
export type {
  LiquidBooleanEstimate,
  LiquidChoiceEstimate,
  LiquidDecisionEstimate,
  LiquidDecisionFailureReason,
  LiquidDecisionOptions,
  LiquidDecisionResult,
  LiquidDecisionsOptions,
  LiquidNumberEstimate,
  LiquidNumberQuestion,
  LiquidScoreEstimate,
  LiquidUnsupportedReason,
} from "./types/liquid-decision.js";
export type {
  NativeBooleanEstimate,
  NativeChoiceEstimate,
  NativeDecisionEstimate,
  NativeDecisionFailureReason,
  NativeDecisionOptions,
  NativeDecisionProvider,
  NativeDecisionResult,
  NativeDecisionsOptions,
  NativeScoreEstimate,
  NativeUnsupportedReason,
} from "./types/native-decision.js";
export type {
  RerankBackendFailure,
  RerankDecisionOptions,
  RerankDecisionQuestion,
  RerankDecisionResult,
  RerankFailureReason,
  RerankProtocol,
  RerankUnsupportedReason,
} from "./types/rerank-decision.js";

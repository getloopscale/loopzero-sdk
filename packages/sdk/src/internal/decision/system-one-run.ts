/**
 * Answering decision questions over System One: one question in one request, or many questions
 * grouped by state into as few requests as the provider's limits allow, with bounded concurrency
 * and one outcome per question.
 *
 * The provider fronts (`liquid-decision.ts`, `native-decision.ts`) own the options, the public
 * types and the typed errors; this module owns the order of the steps and the packing.
 *
 * Internal module, not part of the public API.
 */

import { DecisionRequestError } from "../../decision-evaluation.js";
import type { DecisionQuestion } from "../../types/decision.js";
import {
  type SystemOneEstimate,
  type SystemOneQuestionPlan,
  type SystemOneRead,
  type SystemOneValue,
  systemOneAnswer,
} from "./system-one-codec.js";
import { concurrencyProblem, DEFAULT_CONCURRENCY } from "./system-one-options.js";
import {
  askSystemOne,
  oversizedProblem,
  type SystemOneCall,
  systemOneBody,
  systemOneFailure,
} from "./system-one-transport.js";

/** One answered question, before the front maps it onto its public result. */
export interface SystemOneAnswer {
  kind: DecisionQuestion["kind"];
  value: SystemOneValue;
  reason: string;
  model: string;
  estimate: SystemOneEstimate;
  usage: { inputTokens: number; outputTokens: number };
  booleanThreshold?: number;
}

/** What a front hands the runner. */
export interface SystemOneRunner<E extends Error> {
  call: SystemOneCall;
  /** Plans a question, or throws the front's typed error for an invalid or unsupported one. */
  plan: (question: DecisionQuestion) => SystemOneQuestionPlan;
  /** The front's error for a request that cannot be sent as built (a body over the limit). */
  requestError: (detail: string) => E;
  /** Returns a typed error of the front as is, and rethrows anything else: that is a defect. */
  typed: (error: unknown) => E;
}

/** One item of a batch, at its position in the input. */
export type SystemOneOutcome<E> =
  | { index: number; ok: true; answer: SystemOneAnswer }
  | { index: number; ok: false; error: E };

function answerOf(
  call: SystemOneCall,
  plan: SystemOneQuestionPlan,
  read: SystemOneRead,
  response: { model: string; usage: SystemOneAnswer["usage"] },
): SystemOneAnswer {
  if (read.kind === "refused") {
    const detail = `${call.dialect.displayName} answered this question with a refusal`;
    throw systemOneFailure(call, { reason: "refused", detail });
  }
  const { question } = plan;
  const threshold = call.booleanThreshold;
  const { displayName } = call.dialect;
  const answer = systemOneAnswer({ question, read, booleanThreshold: threshold, displayName });
  return {
    kind: question.kind,
    ...answer,
    model: response.model,
    usage: { ...response.usage },
    ...(question.kind === "boolean" ? { booleanThreshold: threshold } : {}),
  };
}

/** Answer one question in one request. */
export async function answerSystemOneQuestion<E extends Error>(
  runner: SystemOneRunner<E>,
  question: DecisionQuestion,
): Promise<SystemOneAnswer> {
  const { call } = runner;
  const plan = runner.plan(question);
  const body = systemOneBody(call, [plan]);
  const tooLarge = oversizedProblem(call, body);
  if (tooLarge !== undefined) throw runner.requestError(tooLarge);
  const response = await askSystemOne(call, [plan], body);
  return answerOf(call, plan, response.answers[0] as SystemOneRead, response);
}

interface PlannedItem {
  index: number;
  plan: SystemOneQuestionPlan;
}

interface Packed {
  requests: PlannedItem[][];
  alone: PlannedItem[];
}

function fitsOneRequest(call: SystemOneCall, items: readonly PlannedItem[]): boolean {
  if (items.length > call.dialect.maxQuestions) return false;
  const body = systemOneBody(
    call,
    items.map((item) => item.plan),
  );
  return oversizedProblem(call, body) === undefined;
}

function groupByState(items: readonly PlannedItem[]): PlannedItem[][] {
  const groups = new Map<string, PlannedItem[]>();
  for (const item of items) {
    const key = JSON.stringify(item.plan.state);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return [...groups.values()];
}

/** Greedily fill requests from one state's items, in input order. */
function packGroup(call: SystemOneCall, group: readonly PlannedItem[], packed: Packed): void {
  let current: PlannedItem[] = [];
  for (const item of group) {
    if (fitsOneRequest(call, [...current, item])) {
      current.push(item);
      continue;
    }
    if (current.length > 0) packed.requests.push(current);
    current = fitsOneRequest(call, [item]) ? [item] : [];
    if (current.length === 0) packed.alone.push(item);
  }
  if (current.length > 0) packed.requests.push(current);
}

/**
 * Group items by state, then pack each group into requests within the provider's question and
 * body limits. An item too large to fit even alone is returned in `alone`.
 */
function packRequests(call: SystemOneCall, items: readonly PlannedItem[]): Packed {
  const packed: Packed = { requests: [], alone: [] };
  for (const group of groupByState(items)) packGroup(call, group, packed);
  return packed;
}

/** Ask one packed request and write an outcome for every question it carried. */
async function settleRequest<E extends Error>(
  runner: SystemOneRunner<E>,
  items: readonly PlannedItem[],
  outcomes: SystemOneOutcome<E>[],
): Promise<void> {
  const { call } = runner;
  const plans = items.map((item) => item.plan);
  let response: Awaited<ReturnType<typeof askSystemOne>>;
  try {
    response = await askSystemOne(call, plans, systemOneBody(call, plans));
  } catch (error) {
    const typed = runner.typed(error);
    for (const { index } of items) outcomes[index] = { index, ok: false, error: typed };
    return;
  }
  for (const [offset, { index, plan }] of items.entries()) {
    try {
      const read = response.answers[offset] as SystemOneRead;
      outcomes[index] = { index, ok: true, answer: answerOf(call, plan, read, response) };
    } catch (error) {
      outcomes[index] = { index, ok: false, error: runner.typed(error) };
    }
  }
}

/**
 * Answer many questions, one outcome per question in input order. Questions with an equal state
 * share a request; at most `concurrency` requests run at once; a failed request fails every
 * question it carried, and a refused question fails alone.
 */
export async function answerSystemOneQuestions<E extends Error>(
  runner: SystemOneRunner<E>,
  questions: readonly DecisionQuestion[],
  concurrency: number,
): Promise<SystemOneOutcome<E>[]> {
  const { call } = runner;
  const outcomes: SystemOneOutcome<E>[] = new Array(questions.length);
  const planned: PlannedItem[] = [];
  for (const [index, question] of questions.entries()) {
    try {
      planned.push({ index, plan: runner.plan(question) });
    } catch (error) {
      outcomes[index] = { index, ok: false, error: runner.typed(error) };
    }
  }
  const { requests, alone } = packRequests(call, planned);
  for (const { index, plan } of alone) {
    const detail = oversizedProblem(call, systemOneBody(call, [plan])) as string;
    outcomes[index] = { index, ok: false, error: runner.requestError(detail) };
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let position = next++; position < requests.length; position = next++) {
      await settleRequest(runner, requests[position] as PlannedItem[], outcomes);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, requests.length) }, worker));
  return outcomes;
}

/**
 * A front's batch entry point: checks `concurrency` (throwing `DecisionRequestError` before any
 * request), prepares the runner from the other options, answers, and maps each answer onto the
 * front's result.
 */
export async function answerSystemOneBatch<
  E extends Error,
  R,
  O extends { concurrency?: number },
>(batch: {
  questions: readonly DecisionQuestion[];
  options: O;
  prepare: (single: Omit<O, "concurrency">) => SystemOneRunner<E>;
  result: (answer: SystemOneAnswer) => R;
}): Promise<
  Array<{ index: number; ok: true; result: R } | { index: number; ok: false; error: E }>
> {
  const { concurrency = DEFAULT_CONCURRENCY, ...single } = batch.options;
  const problem = concurrencyProblem(concurrency);
  if (problem !== undefined) throw new DecisionRequestError(problem);
  const outcomes = await answerSystemOneQuestions(
    batch.prepare(single),
    batch.questions,
    concurrency,
  );
  return outcomes.map((outcome) =>
    outcome.ok ? { index: outcome.index, ok: true, result: batch.result(outcome.answer) } : outcome,
  );
}

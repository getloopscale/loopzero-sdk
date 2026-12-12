/**
 * A score that is not a whole number, asked as a System One estimate: `{ type: "number", instructions,
 * range: [min, max] }`, which Liquid's d1.2 answers with `number` (the median) and `interval` (the
 * 10th and 90th percentiles). With no `step`, Liquid reads 128 evenly spaced values of the range.
 * Source: https://docs.liquid.ai/lfm/models/d1.md, "Estimate a Number", read 2026-12-07; the
 * earlier models answer `422` ("does not answer estimate questions"), probed the same day.
 *
 * Internal module, not part of the public API.
 */

import type { ScoreDecisionQuestion } from "../../types/decision.js";

/** A range estimate: the median, and the interval from the 10th to the 90th percentile. */
export interface SystemOneRangeEstimate {
  kind: "range";
  median: number;
  interval: [number, number];
}

/** The wire question for a score asked over its range. */
export function rangeWire(
  question: ScoreDecisionQuestion,
  instructions: string,
): Record<string, unknown> {
  return { type: "number", instructions, range: [question.min, question.max] };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Read a `number` answer to a range question, or say what in it is not the documented shape. */
export function readRange(
  raw: Record<string, unknown>,
  range: readonly [number, number],
): { ok: true; value: SystemOneRangeEstimate } | { ok: false; detail: string } {
  const [min, max] = range;
  const { number: median, interval } = raw;
  if (raw.type !== "number") return { ok: false, detail: "it is not a number estimate" };
  if (!isFiniteNumber(median) || median < min || median > max) {
    return { ok: false, detail: `number must be from ${min} to ${max}` };
  }
  if (
    !Array.isArray(interval) ||
    interval.length !== 2 ||
    !interval.every(isFiniteNumber) ||
    (interval[0] as number) > (interval[1] as number)
  ) {
    return { ok: false, detail: "interval must be two numbers, the lower first" };
  }
  return {
    ok: true,
    value: { kind: "range", median, interval: [interval[0] as number, interval[1] as number] },
  };
}

/** The answer and its reason for a range estimate. */
export function rangeAnswer(
  read: SystemOneRangeEstimate,
  displayName: string,
): { value: number; reason: string } {
  const [low, high] = read.interval;
  return {
    value: read.median,
    reason: `${displayName} estimated ${read.median}, with 80% of its estimate from ${low} to ${high}`,
  };
}

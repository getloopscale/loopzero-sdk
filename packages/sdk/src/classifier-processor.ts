/**
 * `ClassifierProcessor`: a {@link Processor} that runs a {@link Classifier} over the user message
 * (in `inputProcessors`) or the text of each model round (in `outputProcessors`) and hands the
 * typed answers to the caller's `onResult`, which blocks, rewrites or lets the text through.
 *
 * Classifier failures fail closed by default (`errorStrategy: "strict"`): a guardrail that could
 * not judge is a guardrail that did not pass.
 */

import {
  type Classifier,
  ClassifierError,
  type ClassifierQuestions,
  type ClassifierResult,
} from "./classifier.js";
import { ConfigurationError } from "./errors.js";
import type { Processor, ProcessorControls } from "./types/processors.js";

/** Where the processor ran. @public */
export type ClassifierProcessorPhase = "input" | "output";

/** What `onResult` receives besides the answers. @public */
export interface ClassifierProcessorContext<QS extends ClassifierQuestions>
  extends ProcessorControls {
  phase: ClassifierProcessorPhase;
  /** The text that was classified, after `maxInputLength`. */
  text: string;
  agentId: string;
  /** The whole result: answers, usage and duration. */
  result: ClassifierResult<QS>;
}

/** How one classification ended. @public */
export type ClassifierProcessorOutcome = "allowed" | "rewritten" | "aborted" | "failed_open";

/** One audit record, passed to `onDecision` after every classification, failed ones included. @public */
export interface ClassifierProcessorDecision<QS extends ClassifierQuestions> {
  processorId: string;
  classifierId: string;
  phase: ClassifierProcessorPhase;
  outcome: ClassifierProcessorOutcome;
  /** The text sent to the classifier, after truncation. */
  text: string;
  agentId: string;
  result?: ClassifierResult<QS>;
  error?: Error;
  /** The reason given to `abort`, when the outcome is `aborted`. */
  abortReason?: string;
  /** Wall time of the classification, retries included. */
  durationMs: number;
}

/** Options of {@link ClassifierProcessor.create}. @public */
export interface ClassifierProcessorOptions<QS extends ClassifierQuestions> {
  /** Unique among the processors of one agent. Default `classifier-<classifier id>`. */
  id?: string;
  classifier: Classifier<QS>;
  /**
   * Apply the policy. Call `ctx.abort(reason)` to stop the run with a tripwire (the reason is
   * yours; nothing from the model is put in it), return a string to replace the text, or return
   * nothing to let it through.
   */
  onResult(
    answers: ClassifierResult<QS>["answers"],
    ctx: ClassifierProcessorContext<QS>,
    // biome-ignore lint/suspicious/noConfusingVoidType: returning nothing lets the text through, the same shape `Processor` allows.
  ): string | void | Promise<string | void>;
  /**
   * Audit hook, awaited after each classification and before the text moves on, so keep it fast
   * (queue the write). An error it throws is reported through `warn` and changes nothing.
   */
  onDecision?(decision: ClassifierProcessorDecision<QS>): void | Promise<void>;
  /**
   * When the classifier fails: `"strict"` (default) stops the run with a tripwire, so nothing
   * unjudged gets through; `"warn"` reports it through `warn` and lets the text through.
   */
  errorStrategy?: "strict" | "warn";
  /** Most characters sent to the classifier; longer text is cut. Positive integer. Default: all. */
  maxInputLength?: number;
}

/** Thrown by `ctx.abort` inside `onResult`; recognised so the audit record says `aborted`. */
function isTripwire(error: unknown, aborted: { reason?: string }): boolean {
  return aborted.reason !== undefined && !(error instanceof ClassifierError);
}

function validate<QS extends ClassifierQuestions>(options: ClassifierProcessorOptions<QS>): void {
  if (typeof options.onResult !== "function") {
    throw new ConfigurationError("ClassifierProcessor: `onResult` must be a function.", {
      code: "invalid_processor_options",
    });
  }
  const max = options.maxInputLength;
  if (max !== undefined && (!Number.isInteger(max) || max <= 0)) {
    throw new ConfigurationError(
      `ClassifierProcessor: \`maxInputLength\` must be a positive integer, got ${max}.`,
      { code: "invalid_processor_options" },
    );
  }
  const strategy = options.errorStrategy;
  if (strategy !== undefined && strategy !== "strict" && strategy !== "warn") {
    throw new ConfigurationError(
      `ClassifierProcessor: \`errorStrategy\` must be "strict" or "warn", got ${String(strategy)}.`,
      { code: "invalid_processor_options" },
    );
  }
}

function cut(text: string, max: number | undefined): string {
  if (max === undefined || text.length <= max) return text;
  // A cut between the two halves of a surrogate pair moves back one: a lone surrogate is invalid UTF-8.
  return text.slice(0, (text.codePointAt(max - 1) ?? 0) > 0xffff ? max - 1 : max);
}

interface RunInput {
  phase: ClassifierProcessorPhase;
  text: string;
  agentId: string;
  controls: ProcessorControls;
}

class ClassifierProcessorRun<QS extends ClassifierQuestions> {
  constructor(
    private readonly processorId: string,
    private readonly options: ClassifierProcessorOptions<QS>,
  ) {}

  async run(input: RunInput): Promise<string | undefined> {
    if (input.text.trim().length === 0) return undefined;
    const sent = cut(input.text, this.options.maxInputLength);
    const started = Date.now();
    const base = {
      processorId: this.processorId,
      classifierId: this.options.classifier.id,
      phase: input.phase,
      text: sent,
      agentId: input.agentId,
    };
    let result: ClassifierResult<QS>;
    try {
      result = await this.options.classifier.decide({ state: sent });
    } catch (error) {
      return this.#failed(input, base, error, started);
    }
    return this.#apply(input, base, result, started);
  }

  async #failed(
    input: RunInput,
    base: Omit<ClassifierProcessorDecision<QS>, "outcome" | "durationMs">,
    error: unknown,
    started: number,
  ): Promise<undefined> {
    const err = error instanceof Error ? error : new Error(String(error));
    const strict = (this.options.errorStrategy ?? "strict") === "strict";
    const code = err instanceof ClassifierError ? err.code : "classifier_failed";
    const reason = `classifier "${this.options.classifier.id}" could not judge the ${input.phase} (${code})`;
    await this.#audit(input.controls, {
      ...base,
      outcome: strict ? "aborted" : "failed_open",
      error: err,
      ...(strict ? { abortReason: reason } : {}),
      durationMs: Date.now() - started,
    });
    if (strict) input.controls.abort(reason);
    input.controls.warn(reason, { error: err.message });
    return undefined;
  }

  async #apply(
    input: RunInput,
    base: Omit<ClassifierProcessorDecision<QS>, "outcome" | "durationMs">,
    result: ClassifierResult<QS>,
    started: number,
  ): Promise<string | undefined> {
    const aborted: { reason?: string } = {};
    const ctx: ClassifierProcessorContext<QS> = {
      phase: input.phase,
      text: base.text,
      agentId: input.agentId,
      result,
      abort: (reason: string): never => {
        aborted.reason = reason;
        return input.controls.abort(reason);
      },
      warn: (message, detail) => input.controls.warn(message, detail),
    };
    let replaced: string | undefined;
    try {
      replaced = (await this.options.onResult(result.answers, ctx)) ?? undefined;
    } catch (error) {
      if (isTripwire(error, aborted)) {
        await this.#audit(input.controls, {
          ...base,
          outcome: "aborted",
          result,
          abortReason: aborted.reason as string,
          durationMs: Date.now() - started,
        });
      }
      throw error;
    }
    await this.#audit(input.controls, {
      ...base,
      outcome: replaced === undefined ? "allowed" : "rewritten",
      result,
      durationMs: Date.now() - started,
    });
    return replaced;
  }

  async #audit(
    controls: ProcessorControls,
    decision: ClassifierProcessorDecision<QS>,
  ): Promise<void> {
    if (this.options.onDecision === undefined) return;
    try {
      await this.options.onDecision(decision);
    } catch (error) {
      controls.warn(`onDecision of processor "${this.processorId}" threw`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * Builds a guardrail processor from a classifier.
 *
 * ```ts
 * const guard = ClassifierProcessor.create({
 *   classifier: safety,
 *   onResult(answers, ctx) {
 *     if (answers.harmful.type === "refusal") ctx.abort("the safety check declined to judge");
 *     if (answers.harmful.type === "answer" && answers.harmful.value) ctx.abort("unsafe request");
 *   },
 * });
 * const agent = await Agent.create({ model, inputProcessors: [guard] });
 * ```
 *
 * `ClassifierProcessor.create` returns a **`Processor`**; the class is the namespace.
 *
 * @public
 */
export class ClassifierProcessor {
  private constructor() {}

  static create<QS extends ClassifierQuestions>(
    options: ClassifierProcessorOptions<QS>,
  ): Processor {
    validate(options);
    const id = options.id ?? `classifier-${options.classifier.id}`;
    const run = new ClassifierProcessorRun(id, options);
    return {
      id,
      processInput: (ctx) =>
        run.run({ phase: "input", text: ctx.message, agentId: ctx.agentId, controls: ctx }),
      processOutput: (ctx) =>
        run.run({ phase: "output", text: ctx.text, agentId: ctx.agentId, controls: ctx }),
    };
  }
}

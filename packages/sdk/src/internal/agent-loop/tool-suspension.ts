/**
 * Thrown by a tool's `ctx.suspend(payload)` to unwind its handler. The executor turns it into a
 * paused call; it never reaches the model or a caller. A leaf module, so the subagent tool can
 * recognise it without importing the executor.
 *
 * @internal
 */
export class ToolSuspensionSignal extends Error {
  constructor(readonly payload: unknown) {
    super("tool suspended");
    this.name = "ToolSuspensionSignal";
  }
}

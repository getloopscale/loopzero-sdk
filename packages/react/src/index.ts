// Client-only public surface for @getloopscale/loopzero-react.
//
// Spec: packages/react/src/wire-format.md (a peer vendor AI Data Stream v1).
//
// Server route handlers (streamAssistant, streamCompletion, streamLoopZeroChat)
// moved to `@getloopscale/loopzero-react/server` because they import @getloopscale/loopzero-sdk
// (node:fs/path) at module-eval time and would leak into the client bundle
// if re-exported here. Pattern mirrors Next.js `next/server`.

// G3 server actions — typed mutation hook (plan g3-server-actions-and-useaction
// v1.2 ADR D2, object-return shape, optimistic/rollback OPT-OUT v1).
export { type ActionErrorLike, type UseActionResult, useAction } from "./use-action.js";
export {
  type UseLoopZeroAssistantOptions,
  type UseLoopZeroAssistantResult,
  useLoopZeroAssistant,
} from "./use-loopzero-assistant.js";
export {
  type ChatMessage,
  type UseLoopZeroChatOptions,
  type UseLoopZeroChatResult,
  useLoopZeroChat,
} from "./use-loopzero-chat.js";
export {
  type UseLoopZeroCompletionOptions,
  type UseLoopZeroCompletionResult,
  useLoopZeroCompletion,
} from "./use-loopzero-completion.js";

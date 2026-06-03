// Server-only entry: handlers that consume @getloopscale/loopzero-sdk (Agent runtime).
// Importing this from a client module is a bug — node:fs / node:path will
// leak into the browser bundle. Use the default `@getloopscale/loopzero-react` entry for
// client hooks.
//
// Pattern: mirrors Next.js `next/server` and Remix loader split.

export { type StreamAssistantOptions, streamAssistant } from "./stream-assistant.js";
export { type StreamCompletionOptions, streamCompletion } from "./stream-completion.js";
export { type StreamLoopZeroChatOptions, streamLoopZeroChat } from "./stream-loopzero-chat.js";

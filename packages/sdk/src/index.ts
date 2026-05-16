// Public API surface for @getloopscale/sdk.
//
// Single source of truth for the contract: docs.md at the repository root.
// Locked names: see CLAUDE.md.

// Agent façade
export { Agent, type AgentPromptResult } from "./agent.js";

// Cron façade
export { Cron } from "./cron.js";

// Errors (runtime classes)
export {
  AuthenticationError,
  ConfigurationError,
  IntegrationNotConnectedError,
  NetworkError,
  RateLimitError,
  LoopZeroAgentError,
  UnknownAgentError,
  UnsupportedRunOperationError,
} from "./errors.js";
// Memory subsystem (public surfaces)
export {
  type DreamingSweepOptions,
  type DreamingSweepResult,
  Memory,
} from "./memory.js";
// LoopZero namespace
export { LoopZero, type LoopZeroRequestOptions } from "./loopzero.js";

// Type contract
export type * from "./types/index.js";

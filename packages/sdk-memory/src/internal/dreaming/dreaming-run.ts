/**
 * Dreaming sweep orchestrator — re-exported from `loopzero-sdk`, not reimplemented here (B-444).
 * One implementation, so `Memory.runDreamingSweep` answers the same with or without this package.
 */
export {
  type DreamingOptions,
  type DreamingResult,
  runDreamingSweep,
} from "loopzero-sdk/internal/memory-store";

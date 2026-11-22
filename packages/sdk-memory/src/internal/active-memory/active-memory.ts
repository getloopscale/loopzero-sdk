/**
 * Active Memory blocking recall — re-exported from `@getloopscale/loopzero-sdk`, not reimplemented here (#1069).
 * The two packages carried copies with the same exported names; a fix to one did not reach users
 * of the other. See `../store/transcript-store.ts` for the same method.
 */
export {
  type ActiveMemoryOptions,
  type ActiveMemoryQueryMode,
  type ActiveMemoryResult,
  type ActiveMemoryStatus,
  type RunActiveMemoryArgs,
  runActiveMemory,
} from "@getloopscale/loopzero-sdk/internal/memory-store";

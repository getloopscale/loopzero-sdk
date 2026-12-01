/**
 * Subpath entry `loopzero-sdk-tools/huggingface`: the `huggingface_search`, `huggingface_read`
 * and `huggingface_papers` tools for the Hugging Face Hub. Shipped from its own entry so the root
 * bundle's gzip budget is untouched.
 */

import type { CustomTool } from "loopzero-sdk";

import {
  type CreateHuggingfacePapersToolOptions,
  createHuggingfacePapersTool,
} from "./huggingface-papers.js";
import {
  type CreateHuggingfaceReadToolOptions,
  createHuggingfaceReadTool,
} from "./huggingface-read.js";
import {
  type CreateHuggingfaceSearchToolOptions,
  createHuggingfaceSearchTool,
} from "./huggingface-search.js";
import type { HuggingfaceClientOptions } from "./internal/huggingface-api.js";

export {
  type CreateHuggingfacePapersToolOptions,
  createHuggingfacePapersTool,
} from "./huggingface-papers.js";
export {
  type CreateHuggingfaceReadToolOptions,
  createHuggingfaceReadTool,
} from "./huggingface-read.js";
export {
  type CreateHuggingfaceSearchToolOptions,
  createHuggingfaceSearchTool,
} from "./huggingface-search.js";
export type { HubRepoKind, HuggingfaceClientOptions } from "./internal/huggingface-api.js";

/**
 * The three Hub tools with one shared configuration (token, timeout, fetch). Per-tool options such
 * as output bounds go to the individual factories.
 */
export function createHuggingfaceTools(
  opts?: HuggingfaceClientOptions & {
    search?: Omit<CreateHuggingfaceSearchToolOptions, keyof HuggingfaceClientOptions>;
    read?: Omit<CreateHuggingfaceReadToolOptions, keyof HuggingfaceClientOptions>;
    papers?: Omit<CreateHuggingfacePapersToolOptions, keyof HuggingfaceClientOptions>;
  },
): CustomTool[] {
  const { search, read, papers, ...client } = opts ?? {};
  return [
    createHuggingfaceSearchTool({ ...search, ...client }),
    createHuggingfaceReadTool({ ...read, ...client }),
    createHuggingfacePapersTool({ ...papers, ...client }),
  ];
}

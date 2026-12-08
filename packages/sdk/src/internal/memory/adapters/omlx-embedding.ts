/**
 * oMLX embedding adapter: memory embeddings from a local oMLX server on Apple Silicon.
 *
 * Sources, read 2026-12-02:
 * - https://github.com/jundot/omlx README: `POST /v1/embeddings` on `http://localhost:8000`, the
 *   embedding families it serves (BERT, BGE-M3, ModernBERT, EmbeddingGemma), model ids that are the
 *   model directory name or an alias set in oMLX, and `omlx serve --api-key` for Bearer auth.
 * - OpenClaw `docs/providers/omlx.md` and `extensions/omlx/memory-embedding-adapter.ts` (commit
 *   29dd5746): the same endpoint, `bge-m3` as the example embedding model, `OMLX_API_KEY` for an
 *   authenticated server and no key for a local one.
 *
 * It shares the chat profile's variables: `OMLX_HOST` moves it to another machine and
 * `OMLX_API_KEY` is sent when set; otherwise the placeholder bearer `omlx-local` goes out, which a
 * server with authentication disabled ignores.
 *
 * oMLX serves whatever is in its model directory, so the id is the one `GET /v1/models` lists. The
 * shared runtime needs each model's vector size up front, so only the ids below are accepted; give
 * a downloaded model one of these names as its oMLX alias, or add its size to the table.
 *
 * Not exercised against a real server: oMLX runs only on Apple Silicon, and the machine that wrote
 * this is x86_64 Linux.
 */

import type { MemoryEmbeddingProviderAdapter } from "../embedding-adapter.js";
import { createOpenAiCompatibleRuntime } from "./openai-compatible.js";

/** Default embedding model id for the oMLX adapter (OpenClaw's documented example). */
export const DEFAULT_OMLX_EMBEDDING_MODEL = "bge-m3";

/** Sent as the Bearer token when `OMLX_API_KEY` is unset; a keyless oMLX server ignores it. */
const OMLX_LOCAL_SENTINEL_KEY = "omlx-local";

/**
 * Output size of each accepted model: `hidden_size` in the model's `config.json` on Hugging Face
 * (read 2026-12-02): BAAI/bge-m3 1024; BAAI/bge-small-en-v1.5 384, bge-base-en-v1.5 768,
 * bge-large-en-v1.5 1024; sentence-transformers/all-MiniLM-L6-v2 384;
 * nomic-ai/modernbert-embed-base 768. EmbeddingGemma is left out: its repository is gated and its
 * size could not be read.
 */
const DIMENSION_BY_MODEL: Record<string, number> = {
  "bge-m3": 1024,
  "bge-small-en-v1.5": 384,
  "bge-base-en-v1.5": 768,
  "bge-large-en-v1.5": 1024,
  "all-MiniLM-L6-v2": 384,
  "modernbert-embed-base": 768,
};

/** Embedding provider adapter `omlx`: a local OpenAI-compatible `/v1/embeddings` on oMLX. */
export const omlxMemoryEmbeddingProviderAdapter: MemoryEmbeddingProviderAdapter = {
  id: "omlx",
  defaultModel: DEFAULT_OMLX_EMBEDDING_MODEL,
  transport: "local",
  authProviderId: "omlx",
  create: (options) => {
    const apiKey = options.apiKey ?? process.env.OMLX_API_KEY ?? OMLX_LOCAL_SENTINEL_KEY;
    return createOpenAiCompatibleRuntime(
      {
        id: "omlx",
        defaultBaseUrl: "http://localhost:8000",
        apiKeyEnv: "OMLX_API_KEY",
        baseUrlEnv: "OMLX_HOST",
        defaultModel: DEFAULT_OMLX_EMBEDDING_MODEL,
        dimensionByModel: DIMENSION_BY_MODEL,
      },
      { ...options, apiKey },
    );
  },
};

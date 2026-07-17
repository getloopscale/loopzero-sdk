---
user-invocable: false
paths:
  - "**/*model*"
  - "**/*Model*"
description: LoopZero SDK model helpers — @getloopscale/loopzero-sdk/models (parseModelId, resolveModelCapabilities, toModelOption, humanizeModelName); API catalog via LoopZero.models.list()
---

# LoopZero Models

Pure, sync, offline helpers for model ids. No network — these read a static catalog
and parse strings. For the live API-backed catalog, use `LoopZero.models.list()` from
the main `@getloopscale/loopzero-sdk` barrel.

```typescript
import {
  parseModelId,
  resolveModelCapabilities,
  toModelOption,
  humanizeModelName,
  type ModelCapabilities,
  type ModelOption,
  type ParsedModelId,
} from "@getloopscale/loopzero-sdk/models";
```

## Parse a model id

`parseModelId` splits on the first `/` into `{ provider, name }`. No `/` means
`provider` is `undefined` (so callers can fall back to env-var detection). Tag
suffixes like `:3b` / `:latest` stay part of `name`.

```typescript
const a: ParsedModelId = parseModelId("anthropic/claude-3-5-sonnet");
// { provider: "anthropic", name: "claude-3-5-sonnet" }

const b = parseModelId("openrouter/meta-llama/llama-3");
// { provider: "openrouter", name: "meta-llama/llama-3" }  (embedded slash kept)

const c = parseModelId("claude-sonnet-4-6");
// { provider: undefined, name: "claude-sonnet-4-6" }
```

## Gate features by capability

`resolveModelCapabilities` returns typed flags + token limits from an OFFLINE
catalog. It strips routing prefixes (`openrouter/`/`vertex/`/`bedrock/`) and the
OpenRouter `:variant` suffix before lookup; unknown models get conservative defaults.

```typescript
const caps: ModelCapabilities = resolveModelCapabilities("anthropic/claude-3-5-sonnet");
// { supportsVision, supportsStructuredOutput, supportsToolUse,
//   supportsCacheControl, maxContextTokens, maxOutputTokens }

if (!caps.supportsVision) {
  throw new Error("This model cannot accept images");
}
```

## Build dropdown options

`humanizeModelName` produces a best-effort label; `toModelOption` composes it with
`parseModelId` into `{ value, label, provider }`.

```typescript
humanizeModelName("anthropic/claude-3-5-sonnet"); // "Claude 3 5 Sonnet"

const opt: ModelOption = toModelOption("openrouter/meta-llama/llama-3");
// { value: "openrouter/meta-llama/llama-3", label: "...", provider: "openrouter" }
```

## Live catalog (API-backed)

```typescript
import { LoopZero } from "@getloopscale/loopzero-sdk";

const models = await LoopZero.models.list({ apiKey: process.env.LOOPZERO_API_KEY });
const options: ModelOption[] = models.map((m) => toModelOption(m.id));
```

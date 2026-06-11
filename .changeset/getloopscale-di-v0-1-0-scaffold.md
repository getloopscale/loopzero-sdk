---
"@getloopscale/loopzero-di": minor
---

Initial scaffold of `@getloopscale/loopzero-di` — lightweight TypeScript dependency injection container for the loopzero ecosystem.

Foundation for `@getloopscale/loopzero-orm` (P2) and `@getloopscale/loopzero-http-decorators` (P3). NestJS-compatible API with `@Injectable`, `@Inject`, `@Module`, `providers: []`, plus three lifecycle scopes (`SINGLETON`, `TRANSIENT`, `REQUEST` via `AsyncLocalStorage`).

Agent-aware integration ships as a companion package `@getloopscale/loopzero-di-agent` with `@InjectAgent()` decorator + REQUEST-scoped `Agent.create()` factory, so every HTTP request gets an isolated Agent instance automatically.

Polyglot story (Python equivalent) deferred to P2 (schema export to JSON Schema + SQL migrations) and P3 (OpenAPI 3.x emit from `@Controller` decorators), NOT in `@getloopscale/loopzero-di` itself — DI containers are intrinsically language-specific runtime constructs. See ADR D11 of the implementation plan.

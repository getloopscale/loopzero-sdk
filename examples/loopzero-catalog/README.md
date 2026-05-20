# LoopZero catalog

Demonstrates the `LoopZero` namespace — the read-only catalog endpoints
that surface user identity, available models, connected repositories,
and the provider catalog.

## Run

```bash
pnpm install --ignore-workspace
cp .env.example .env
pnpm dev
```

## Routing

The SDK routes catalog reads based on configuration:

| Configuration | Path |
| --- | --- |
| `LOOPZERO_API_BASE_URL` set + real key | Real HTTP against the PaaS catalog endpoint |
| Fixture key (`loopzero_test_*`) + no base URL | Deterministic fixture data (this example's default) |

The example ships with a fixture key so it runs out of the box. When
LoopScale PaaS ships, swap `.env` to a real `LOOPZERO_API_KEY` + `LOOPZERO_API_BASE_URL`
to hit the live catalog without code changes.

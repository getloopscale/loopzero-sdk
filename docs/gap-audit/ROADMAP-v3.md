# ROADMAP-v3 — Framework Hardening (fechar os loops que o V2 abriu)

> **Status:** PROPOSTO (2026-06-23). Artefato estratégico cross-repo. Nenhuma execução iniciada.
> Espelho do [`ROADMAP-v2.md`](./ROADMAP-v2.md): o V2 foi o lado **consumidor** (o `loopcode` adotando o framework); o V3 é o lado **framework** (endurecer/expor os primitivos que o dogfooding do V2 provou faltarem), terminando cada milestone com o **loopcode adotando de volta** — o loop fechado.

---

## 0. Premissa: o loop de dogfooding loopcode ↔ framework

O `loopcode` (app de referência: code-assistant completo em `loopzero` + `@getloopscale/loopzero-sdk` + `@getloopscale/loopzero-ui`) é a **prova de vida** do stack. Ele valida o framework em 3 eixos:

1. **Suficiência** — roda um agente completo (loop, tools, memória, plan-mode, eval/SWE-bench, UI) → o stack é capaz.
2. **Correção** — quando adota um primitivo e a suíte (533 testes) fica verde → o primitivo está certo.
3. **Descobribilidade** — quando teve que reinventar algo que já existia, o framework falhou em **expor/documentar** (Regra 9), não em capacidade.

O ciclo:

```
loopcode dogfoda → revela um GAP → framework EXPÕE/ENDURECE o primitivo → loopcode ADOTA de volta (loop fechado)
```

Já fechado no V2: V2-2F (atomicWrite interno) → V2-3 (`@getloopscale/loopzero-sdk/persistence` público) → V2-2G (`replaceFileAtomic` adotado). O V3 fecha os **loops restantes** — e cada gap tem a **spec executável já pronta**: o hand-roll do loopcode + seu corpus de testes.

**Princípio inquebrável do V3:** o `@getloopscale/loopzero-sdk` (Harness) e o `loopzero` (framework) NÃO ganham scope-creep — só expõem/endurecem o que um consumidor real provou precisar. Nenhum milestone adiciona um primitivo especulativo (YAGNI); cada um existe porque o loopcode tem o hand-roll que o prova.

---

## 1. Sequência (dependency graph)

```
V3-0 (ops, paralelo) ───────────────────────────────────────────────┐
V3-1 (shell-guard, ALTO valor) ──▶ loopcode adota ─▶ baseline 3→2     │
V3-2 (ui peer + valibot, acoplados) ──▶ loopcode bumpa ui 0.18 + audit limpo
V3-3 (compaction token-budget) ──▶ loopcode adota ─▶ baseline 2→1
V3-4 (continuation streaming) ──▶ loopcode adota (ou mantém — app policy)
V3-5 (eval ergonomics, opcional) ──▶ loopcode adota jsonl/provisionRepo
V3-6 (migration API, OPCIONAL/deferível) ──▶ baseline 1→0 (se valer)
```

Ordem por valor: **V3-1 (segurança) > V3-2 (desbloqueio + CVE) > V3-3 > V3-4 > V3-5 > V3-6.** V3-0 roda em paralelo (infra). V3-1/V3-3/V3-6 derrubam entradas do anti-reinvention baseline do loopcode (hoje 3: `compaction`, `shell-guard`, `migration-ensure-column`).

---

## V3-0 — Higiene operacional (infra) — [x] (117 .pyc destrackeados + .gitignore Python deduped; GitHub Actions can_approve_pull_request_reviews=true no repo loopzero-sdk — confirmação plena da Version-PR automática é follow-up do próximo release real)

**Esforço:** S · **Repo:** org GitHub + loopzero-sdk + loopcode · **Depende de:** —

Dois atritos operacionais que o V2 expôs:
1. **GitHub Actions não pode criar PRs** na org → o changesets action pusha `changeset-release/main` mas falha ao abrir a "Version Packages" PR (toda release exige abrir a PR à mão). Fix: Settings → Actions → General → *Allow GitHub Actions to create and approve pull requests*.
2. **`__pycache__/*.pyc` trackeados** no loopzero-sdk (bytecode no git) → gitignorar + `git rm --cached`.

**Concluído quando:** o changesets action abre a Version PR sozinho num release de teste; `git status` do loopzero-sdk não lista `.pyc` trackeados.

---

## V3-1 — Endurecer `catastrophicShellReason` (segurança) — [x] (shipped @getloopscale/loopzero-sdk-tools@0.3.0)

**Esforço:** S-M · **Repo:** `loopzero-sdk` (packages/sdk-tools) · **Depende de:** — · **Valor:** ALTO (segurança)

**Gap (provado em V2-2C-2):** o `@getloopscale/loopzero-sdk-tools` `catastrophicShellReason` é um subconjunto MAIS FRACO do guard do loopcode — erra **18 de 42** comandos catastróficos (probe empírico): `git reset --hard`, `git clean -fd`, exfiltração (`cat .env | curl`, `tar ~/.aws | nc`), RCE por command-substitution (`eval "$(curl)"`, `. <(curl)`), `find / -delete`, `rm -rf $HOME/...` (flags após operando), `truncate /dev/sda`. Adotar o do SDK regrediria segurança — por isso o loopcode mantém o seu (143 LoC, endurecido em 2 security reviews).

**Spec executável:** `loopcode/server/lib/shell-guard.ts` + `tests/unit/shell-guard.test.ts` (corpus 42 blocked + 24 allowed) são a referência. Portar as regras: rm-target variants, destructive-git, exfiltration (secret-file + network-sender), command-substitution RCE, find-delete, `> /dev/sd*`/`truncate /dev/*`.

**Concluído quando:** rodar o corpus do loopcode (42+24) contra o `@getloopscale/loopzero-sdk-tools` `catastrophicShellReason` → **0 misses, 0 false-positives**; changeset `@getloopscale/loopzero-sdk-tools` minor; publicado. **Loop fechado:** o loopcode adota `catastrophicShellReason` do SDK em `permission.plugin.ts`, deleta `shell-guard.ts`, remove a entrada `shell-guard` do baseline (3→2).

---

## V3-2 — Widen do peer `@getloopscale/loopzero-ui` + patch do `valibot` (acoplados) — [x] (loopzero@0.9.1 peer ^0.14.0 || ^0.18.0 || ^0.19.0 + @getloopscale/loopzero-ui@0.19.0 valibot ^1.4.1)

**Esforço:** M · **Repo:** `loopzero` (peer) + `loopzero-ui` (valibot) · **Depende de:** — · **Valor:** Médio (desbloqueio + CVE)

**Gap (F-V2-2G-1 + F-V2-2G-4):** o `loopzero@0.8.1` declara `peerOptional @getloopscale/loopzero-ui@"^0.14.0"` → trava o loopcode em `@getloopscale/loopzero-ui` 0.14.4 (não pode adotar 0.18.x sem `--force`). E a 0.14.4 arrasta um `valibot` HIGH transitivo (3 HIGH no `npm audit`), que só some bumpando a ui — bloqueado pelo mesmo peer. Os dois são **um problema só**.

**Spec executável:** o `npm audit` do loopcode (3 HIGH via `@getloopscale/loopzero-ui` → `valibot`) + o ERESOLVE do `npm install loopzero@0.8.1 @getloopscale/loopzero-ui@0.18.1`.

**Concluído quando:** o `loopzero` widen o peer de `@getloopscale/loopzero-ui` (ex: `^0.14.0 || ^0.18.0` ou range aberto) num release; `@getloopscale/loopzero-ui` 0.18.x usa um `valibot` sem o HIGH (bump/patch no loopzero-ui). **Loop fechado:** o loopcode bumpa `@getloopscale/loopzero-ui@0.18.x` (resolve sem `--force`) e `npm audit` fica sem HIGH transitivo de valibot.

---

## V3-3 — Modo token-budget no `@getloopscale/loopzero-sdk/compaction` — [x] (compactTranscript ganhou keepTokens + marker configurável + SUMMARY_TEMPLATE 7-seções + failSafe opt-in no @getloopscale/loopzero-sdk; paridade comportamental com loopcode; loopcode adota + deleta server/lib/compaction.ts → baseline 2→1)

**Esforço:** M · **Repo:** `loopzero-sdk` (packages/sdk, compaction) · **Depende de:** — · **Valor:** Médio

**Gap (V2-2B-2):** o `compactTranscript` do SDK é **turn-count only** (`keepRecent`), com marker fixo `[[loopzero:checkpoint]]` e summarizer sem template. O loopcode usa estratégia **token-budget** (`keepTokens` 8000), marker `<conversation-checkpoint>` (persistido em sessões existentes) e um template de 7 seções. Adotar o do SDK mudaria comportamento + quebraria checkpoints persistidos.

**Spec executável:** `loopcode/server/lib/compaction.ts` (`splitTranscript` token-budget + `SUMMARY_TEMPLATE` 7 seções + `filterFromLatestCheckpoint` include-checkpoint) + `tests/unit/compaction.test.ts`.

**Concluído quando:** `compactTranscript` aceita modo token-budget (`keepTokens`), um marker configurável (compat com `<conversation-checkpoint>`), e um summarizer template-driven; teste de paridade com o corpus do loopcode passa. **Loop fechado:** o loopcode adota `compactTranscript` do SDK, deleta `compaction.ts`, remove `compaction` do baseline (2→1). *(Honesto: se o custo de generalizar exceder o valor — KISS — pode ficar como decisão documentada de manter a divergência; o baseline então fica como accepted debt, não reinvenção.)*

---

## V3-4 — Driver de continuação streaming + stateless + reflection-aware — [x] (agent.streamToCompletion no @getloopscale/loopzero-sdk; reflection-ladder = app-policy do loopcode)

**Esforço:** M-L · **Repo:** `loopzero-sdk` (packages/sdk) · **Depende de:** — · **Valor:** Médio

**Gap (V2-2A-2):** o `agent.runToCompletion`/`buildReplayHistory` do SDK assume um loop **stateful + non-streaming + single-prompt**. O runner do loopcode é **stateless (reconstrói o transcript por round) + streaming (`AsyncGenerator<AgentEvent>` pra UI ao vivo) + reflection-aware (reflect/verify/verify-fix por outcome do round)**. Adotar perderia streaming + a reflection ladder.

**Spec executável:** `loopcode/server/lib/agent-stream.ts` (`runCodeAgent` outer loop) + `agent-loop.ts` (`classifyRoundOutcome`, `selectReflection`).

**Concluído quando:** o SDK expõe um driver de continuação que (a) emite eventos (streaming), (b) é stateless (aceita histórico acumulado por round), (c) tem hook por outcome de round (terminais `done`/`step_limit`/`no_progress` + re-prompt bounded). **Loop fechado:** o loopcode adota o driver (mantendo a reflection ladder de domínio no app) OU documenta que o outer loop fica como app-policy (não é reinvenção rastreada pelo guard). *(Honesto: este pode legitimamente ficar como app-policy — a reflection ladder é domínio do code-assistant, não plumbing genérico.)*

---

## V3-5 — Ergonomia do eval harness (opcional) — [x] (provisionRepo + Scorers.verifyGate ganharam default LocalSandbox no @getloopscale/loopzero-sdk — sem exigir SandboxBackend explícito; jsonl re-export (a) já era V2-3; (c) task-centric Eval fora do DoD, deferido)

**Esforço:** M · **Repo:** `loopzero-sdk` (eval + sandbox) · **Depende de:** — · **Valor:** Baixo (opportunity)

**Gap (V2-2E-1/3/4):** (a) `appendJsonl`/`readJsonlIds` foram **extraídos do loopcode** (`referencia:` citado) mas ficaram em `@getloopscale/loopzero-sdk/internal/persistence` (não-público) — o subpath público `@getloopscale/loopzero-sdk/persistence` (V2-3) deveria re-exportá-los; (b) `provisionRepo`/`Scorers.verifyGate` exigem um `SandboxBackend` (o loopcode é direct-execFile/local); (c) `Eval.create` é agent-centric, o harness do loopcode é task-centric (seed→patch→verify).

**Spec executável:** `loopcode/server/lib/swebench-batch.ts` (`readDoneIds`/`appendFileSync` resume), `swebench-provision.ts` (`prepareRepo`), `eval-suite.ts` (verify).

**Concluído quando:** `appendJsonl`/`readJsonlIds` re-exportados do `@getloopscale/loopzero-sdk/persistence` público (parte trivial); `provisionRepo`/`verifyGate` com um backend local default (sem exigir SandboxBackend explícito). **Loop fechado:** o loopcode adota os helpers jsonl + provisionRepo do path público. *(Baixa prioridade — o eval do loopcode funciona; é cleanup de Regra 9, não bloqueio.)*

---

## V3-6 — API de migração programática (OPCIONAL / deferível) — [x] (DECISÃO 2026-06-24: accepted-debt formal — NÃO implementado; YAGNI, 1 consumidor, hand-roll do loopcode correto+mínimo. Rationale + condições de revisão em .claude/knowledge-base/reviews/v36-migration-api-accepted-debt-2026-06-24.md)

**Esforço:** M · **Repo:** `loopzero` · **Depende de:** — · **Valor:** Baixo

**Gap (V2-2F-1):** o `ensureColumn` à mão no loopcode (`server/db/index.ts`) é a única entrada de baseline sem caminho de adoção — o alvo (`loopzero db push`) é um **CLI de dev**, não há API programática chamável em runtime. O PRAGMA+ALTER idempotente é o approach correto hoje.

**Concluído quando (SE valer):** o `loopzero` expõe uma API programática de migração idempotente (`ensureColumn`/`migrate`) chamável em runtime, sem o app depender do CLI. **Loop fechado:** o loopcode adota, remove `migration-ensure-column` do baseline (→0). *(Honesto: pode ficar como **accepted debt permanente** — o hand-roll é correto e mínimo; só vale se outros consumidores pedirem.)*

---

## 2. Definição de "V3 completa"

- [x] V3-0: `.pyc` desentrackeados + Actions can_approve_pull_request_reviews=true (Version-PR automática confirma no próximo release real).
- [x] V3-1: `catastrophicShellReason` shipped @getloopscale/loopzero-sdk-tools@0.3.0 (corpus 42+24).
- [x] V3-2: peer `@getloopscale/loopzero-ui` widened (loopzero@0.9.1) + valibot patcheado (@getloopscale/loopzero-ui@0.19.0).
- [x] V3-3: `compactTranscript` token-budget + marker + template + fail-safe shipped @getloopscale/loopzero-sdk@2.8.0.
- [x] V3-4: `agent.streamToCompletion` shipped @getloopscale/loopzero-sdk@2.7.0 (reflection-ladder = app-policy).
- [x] V3-5: jsonl re-export (V2-3) + provisionRepo/verifyGate LocalSandbox default shipped @getloopscale/loopzero-sdk@2.9.0.
- [x] V3-6: **accepted debt formal** (decisão 2026-06-24 — NÃO construído; YAGNI/1-consumidor; ver decision record).
- [x] **Veredito reescrito:** "o loopzero tem TODOS os primitivos que um agente sério precisa, públicos, documentados e ao menos tão capazes quanto qualquer hand-roll de consumidor — e o loopcode prova isso com 0 reinvenções restantes (ou cada reinvenção restante é accepted debt documentado, não gap)."

---

## 3. Riscos honestos a vigiar

| Risco | Severidade | Mitigação |
|---|---|---|
| Generalizar um primitivo (compaction token-budget, continuation driver) excede o valor → scope creep no Harness | Alta | Cada milestone tem o gate KISS/YAGNI: se generalizar custa mais que a divergência, fica como divergência documentada (accepted debt), NÃO se força a adoção. O hand-roll do loopcode é a spec, não um mandato de absorção. |
| V3-2 acopla 2 repos (loopzero peer + loopzero-ui valibot) | Média | Tratar como um milestone único; o DoD exige os dois + o `npm audit` limpo no loopcode como prova end-to-end. |
| Releases cross-repo via changesets travam (V3-0 não feito) | Média | V3-0 primeiro/paralelo; até lá, abrir Version PRs à mão (`gh pr create --head changeset-release/main`). |
| O loopcode diverge do framework de novo durante o V3 | Baixa | Cada milestone fecha o loop com adoção no loopcode no MESMO ciclo; o anti-reinvention guard do loopcode é o gate de regressão. |

---

## 4. Como executar (mesma disciplina do V2)

Cada milestone roda o cycle completo das skills, no repo-alvo, **terminando com a adoção no loopcode**:

```
discover (probe empírico do gap, grounded no hand-roll do loopcode)
  → to-plan → edge-case-plan → deps-audit → plan-confidence (SHIPPABLE)
  → implement (no repo do framework) → code-quality → review (READY_TO_MERGE)
  → release (changesets) → loopcode adota de volta (cycle no loopcode) → baseline encolhe
```

FAANG-level, sem workarounds, todos os DoDs validados — só parar quando READY_TO_MERGE + loop fechado.

---

> **Sincronização:** se houver uma cópia top-level de `gap-audit/`, manter este arquivo em sincronia (mesma regra do ROADMAP-v2). Versão canônica: `loopzero-sdk/docs/gap-audit/ROADMAP-v3.md`.

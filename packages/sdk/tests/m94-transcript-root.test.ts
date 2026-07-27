/**
 * M94 Fase 1 — a raiz de transcript honra LOOPZERO_HOME como seus irmãos.
 *
 * O ROADMAP diz "como `catalog-source-models-dev.ts:49`". Medido: aquele irmão é
 * **home-ancorado com override por env**. O `getLoopZeroHome(cwd)` de `paths.ts`
 * é **cwd-ancorado** — reusá-lo moveria o transcript de todo mundo que NÃO define
 * a variável, muito além do risco #1 do ROADMAP. Ver ADR-2 do plano.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultBaseDir, transcriptRoot } from "../src/internal/persistence/session-transcript.js";

const original = process.env.LOOPZERO_HOME;
afterEach(() => {
  if (original === undefined) delete process.env.LOOPZERO_HOME;
  else process.env.LOOPZERO_HOME = original;
});

describe("M94 — transcriptRoot", () => {
  it("honra LOOPZERO_HOME quando setada", () => {
    process.env.LOOPZERO_HOME = "/tmp/m94-raiz-custom";
    expect(transcriptRoot()).toBe("/tmp/m94-raiz-custom");
  });

  it("ignora LOOPZERO_HOME vazia ou só com espaço (mesma disciplina do irmão)", () => {
    process.env.LOOPZERO_HOME = "   ";
    expect(transcriptRoot()).toBe(join(homedir(), ".loopzero"));
  });

  it("faz fallback para ~/.loopzero — NÃO para <cwd>/.loopzero (ADR-2)", () => {
    delete process.env.LOOPZERO_HOME;
    expect(transcriptRoot()).toBe(join(homedir(), ".loopzero"));
    expect(transcriptRoot()).not.toBe(join(process.cwd(), ".loopzero"));
  });

  it("defaultBaseDir delega — inline de homedir() reprova aqui", () => {
    process.env.LOOPZERO_HOME = "/tmp/m94-delega";
    expect(defaultBaseDir()).toBe("/tmp/m94-delega");
  });
});

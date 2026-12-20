import { cpus } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Default is os.availableParallelism(): one fork per core, each booting a full
    // test environment. Capping leaves headroom for the host, and costs no wall-clock
    // because the gain above this point was already noise when measured.
    maxWorkers: Math.max(2, cpus().length - 4),
    environment: "node",
    // Most suites here open SQLite files, load the better-sqlite3 and sqlite-vec addons, or write
    // memory files with fsync. Alone they take 30 to 40 ms. `pnpm validate` builds, typechecks and
    // tests every package at once, and when that pushes the host into swap every page fault and
    // fsync stalls: a reproduction in a 1.2 GB cgroup next to a memory hog took the same tests to
    // 1.8, 5.0 and 14.6 s (#189). The budget covers that stall with headroom, as the SDK's 20 s
    // does for its own suites; a real hang still fails.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    pool: "forks",
  },
});

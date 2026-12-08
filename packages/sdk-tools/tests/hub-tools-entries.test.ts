import { describe, expect, it } from "vitest";

import * as GithubEntry from "../src/github.js";
import * as HuggingfaceEntry from "../src/huggingface.js";
import * as Root from "../src/index.js";

// The entries are imported at the top of the file, so vitest transforms them while collecting the
// file. Importing them inside a test charged that transform to the test's 5 s budget, which a
// loaded machine exceeded.

describe("loopzero-sdk-tools/github and /huggingface — subpath entries", () => {
  it("exports_the_github_factories_from_the_github_entry", () => {
    const entry = GithubEntry;

    expect(entry.createGithubReadTool().name).toBe("github_read");
    expect(entry.createGithubSearchTool().name).toBe("github_search");
    expect(entry.createGithubCommitsTool().name).toBe("github_commits");
    expect(entry.createGithubActionsTool().name).toBe("github_actions");
    expect(entry.createGithubChecksTool().name).toBe("github_checks");
    expect(entry.createGithubTools()).toHaveLength(5);
  });

  it("exports_the_hub_factories_from_the_huggingface_entry", () => {
    const entry = HuggingfaceEntry;

    expect(entry.createHuggingfaceSearchTool().name).toBe("huggingface_search");
    expect(entry.createHuggingfaceReadTool().name).toBe("huggingface_read");
    expect(entry.createHuggingfacePapersTool().name).toBe("huggingface_papers");
  });

  it("keeps_the_github_and_hub_factories_off_the_root_barrel", () => {
    for (const name of [
      "createGithubReadTool",
      "createGithubSearchTool",
      "createGithubCommitsTool",
      "createGithubActionsTool",
      "createGithubChecksTool",
      "createHuggingfaceReadTool",
      "createHuggingfaceTools",
    ]) {
      expect(name in Root).toBe(false);
    }
  });
});

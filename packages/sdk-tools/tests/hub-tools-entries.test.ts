import { describe, expect, it } from "vitest";

import * as Root from "../src/index.js";

describe("loopzero-sdk-tools/github and /huggingface — subpath entries", () => {
  it("exports_the_github_factories_from_the_github_entry", async () => {
    const entry = await import("../src/github.js");

    expect(entry.createGithubReadTool().name).toBe("github_read");
    expect(entry.createGithubSearchTool().name).toBe("github_search");
    expect(entry.createGithubTools()).toHaveLength(2);
  });

  it("exports_the_hub_factories_from_the_huggingface_entry", async () => {
    const entry = await import("../src/huggingface.js");

    expect(entry.createHuggingfaceSearchTool().name).toBe("huggingface_search");
    expect(entry.createHuggingfaceReadTool().name).toBe("huggingface_read");
    expect(entry.createHuggingfacePapersTool().name).toBe("huggingface_papers");
  });

  it("keeps_the_github_and_hub_factories_off_the_root_barrel", () => {
    for (const name of [
      "createGithubReadTool",
      "createGithubSearchTool",
      "createHuggingfaceReadTool",
      "createHuggingfaceTools",
    ]) {
      expect(name in Root).toBe(false);
    }
  });
});

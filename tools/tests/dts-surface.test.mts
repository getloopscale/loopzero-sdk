import { describe, expect, it } from "vitest";
import { diffSnapshots } from "../dts-surface.mjs";

const snapshot = (exports: Record<string, unknown>, reached: Record<string, unknown> = {}) => ({
  entries: { "pkg#import": exports },
  reached: { "pkg#import": reached },
});

describe("diffSnapshots", () => {
  it("test_identical_snapshots_have_no_difference", () => {
    const s = snapshot({ run: { meaning: "function", value: "() => void" } }, { Opts: ["a: string"] });
    expect(diffSnapshots(s, structuredClone(s))).toEqual([]);
  });

  it("test_a_removed_export_is_reported_by_entry_and_name", () => {
    const before = snapshot({ run: { meaning: "function" }, stop: { meaning: "function" } });
    const after = snapshot({ run: { meaning: "function" } });
    expect(diffSnapshots(before, after)).toEqual(["export pkg#import stop: removed"]);
  });

  it("test_a_changed_reached_type_reports_both_expansions", () => {
    const before = snapshot({}, { Opts: ["a: string"] });
    const after = snapshot({}, { Opts: ["a: number"] });
    expect(diffSnapshots(before, after)).toEqual([
      "reached pkg#import Opts: changed",
      '    before: ["a: string"]',
      '    after:  ["a: number"]',
    ]);
  });

  it("test_an_entry_missing_from_the_new_snapshot_is_reported_once", () => {
    const before = snapshot({ run: { meaning: "function" } });
    expect(diffSnapshots(before, { entries: {}, reached: {} })).toEqual(["entry pkg#import: removed"]);
  });
});

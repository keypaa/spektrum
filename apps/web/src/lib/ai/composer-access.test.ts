import { describe, expect, it } from "vitest";
import { aiComposerEnabled } from "./composer-access";

const base = {
  isProjectOwner: true,
  keyConfigured: false,
  isGlobalOwner: true,
  deploymentKey: false,
};

describe("aiComposerEnabled", () => {
  it("is off for a non-owner member even with their own key or a deployment key", () => {
    expect(
      aiComposerEnabled({ ...base, isProjectOwner: false, keyConfigured: true }),
    ).toBe(false);
    expect(
      aiComposerEnabled({ ...base, isProjectOwner: false, deploymentKey: true }),
    ).toBe(false);
  });

  it("is on for the project owner with a configured key", () => {
    expect(aiComposerEnabled({ ...base, keyConfigured: true })).toBe(true);
  });

  it("is on for the project owner using the deployment key", () => {
    expect(aiComposerEnabled({ ...base, deploymentKey: true })).toBe(true);
  });

  it("is off for the owner with neither a key nor a deployment key", () => {
    expect(aiComposerEnabled(base)).toBe(false);
  });
});

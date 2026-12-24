import { describe, expect, it, vi } from "vitest";
import { pageBrowser } from "./browser";

vi.mock("playwright-core", () => ({
  chromium: { launch: () => Promise.reject(new Error("Executable doesn't exist")) },
}));

describe("pageBrowser", () => {
  it("says how to install Chromium when it cannot start", async () => {
    // arrange
    const browser = pageBrowser(["example.com"], "agent");

    // act
    const attempt = browser.evaluate(
      { url: "https://example.com/" },
      { inject: "", timeout: 1000 },
    );

    // assert
    await expect(attempt).rejects.toThrow(/playwright-core install chromium-headless-shell/);
  });

  it("closes without starting Chromium when nothing was evaluated", async () => {
    // arrange
    const browser = pageBrowser([], "agent");

    // act
    const closing = browser.close();

    // assert
    await expect(closing).resolves.toBeUndefined();
  });
});

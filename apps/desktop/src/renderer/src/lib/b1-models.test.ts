// B1 (L1's open question 1): a router's free model says, under its name in the picker, that a third party the person
// cannot see serves it and may keep prompts. Only a router's free offer: not a paid model, not a model on the person's
// own machine or network, not a first-party model id.
import { describe, expect, it } from "vitest";
import { isRoutedFree } from "./models";

const m = (modelKey: string, accountBaseUrl: string, prices: { inputPerMTok: number; outputPerMTok: number } | null = null) => ({ modelKey, accountBaseUrl, prices });

describe("B1 a router's free model is marked in the picker", () => {
  it("marks a router's free offer, by its :free id or its price of 0", () => {
    expect(isRoutedFree(m("deepseek/deepseek-v4.1-flash:free", "https://router.example/api/v1"))).toBe(true);
    expect(isRoutedFree(m("z-ai/glm-5.3", "https://router.example/api/v1", { inputPerMTok: 0, outputPerMTok: 0 }))).toBe(true);
  });
  it("leaves a paid model, an unknown price, a first-party id and a model on the person's own machine or network alone", () => {
    expect(isRoutedFree(m("z-ai/glm-5.3", "https://router.example/api/v1", { inputPerMTok: 0.3, outputPerMTok: 1.2 }))).toBe(false);
    expect(isRoutedFree(m("z-ai/glm-5.3", "https://router.example/api/v1"))).toBe(false);
    expect(isRoutedFree(m("free-model", "https://api.example.com/v1", { inputPerMTok: 0, outputPerMTok: 0 }))).toBe(false);
    for (const local of ["http://localhost:11434/v1", "http://127.0.0.1:1234/v1", "http://[::1]:8080/v1", "http://192.168.0.20:8000/v1", "http://10.0.0.5/v1", "http://gpu-box.local/v1"])
      expect(isRoutedFree(m("qwen/qwen3:free", local)), local).toBe(false);
    expect(isRoutedFree(m("qwen/qwen3:free", "not a url"))).toBe(false);
  });
});

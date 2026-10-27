import { describe, expect, test } from "bun:test";
import { ALIBABA_MODELS } from "@zeta/openai";
import { alibabaProvider } from "../../src/providers/providers";

describe("alibabaProvider", () => {
  test("no key: no models; a stored key gives the fixed Token Plan list", async () => {
    const before = process.env.ALIBABA_API_KEY;
    delete process.env.ALIBABA_API_KEY;
    try {
      const key: { value?: string } = {};
      const p = alibabaProvider({ key, checkKey: async () => undefined });
      expect(await p.load()).toEqual({ kind: "no-key" });
      p.setKey("sk-sp-1");
      expect(key.value).toBe("sk-sp-1");
      const state = await p.load();
      expect(state).toMatchObject({ kind: "ready", auth: "stored key" });
      if (state.kind !== "ready") throw new Error("not ready");
      expect(state.models.map((m) => m.value)).toEqual(ALIBABA_MODELS.map((m) => m.value));
      expect(state.models[0]).toMatchObject({ value: "qwen3.8-max", id: "qwen3.8-max" });
      expect(state.models[0]!.effort).toEqual(["low", "medium", "xhigh"]);
      expect(state.models.find((m) => m.value === "qwen3.7-max")!.effort).toBeUndefined();

      process.env.ALIBABA_API_KEY = "env";
      expect(await p.load()).toMatchObject({ auth: "ALIBABA_API_KEY" });
    } finally {
      if (before === undefined) delete process.env.ALIBABA_API_KEY;
      else process.env.ALIBABA_API_KEY = before;
    }
  });
});

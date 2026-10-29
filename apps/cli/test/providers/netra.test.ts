import { describe, expect, test } from "bun:test";
import { NetraModels } from "@zeta/openai";
import { netraProvider } from "../../src/providers/providers";

const LIST = {
  data: [
    {
      id: "deepseek/deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      architecture: { input_modalities: ["text", "image"] },
      supported_parameters: ["reasoning", "tools"],
    },
  ],
};

describe("netraProvider", () => {
  test("no key: no models; a stored key gives the list of the API", async () => {
    const before = process.env.NETRA_API_KEY;
    delete process.env.NETRA_API_KEY;
    try {
      const key: { value?: string } = {};
      const fetchFn = (async () => new Response(JSON.stringify(LIST))) as unknown as typeof fetch;
      const p = netraProvider({ key, models: new NetraModels({ apiKey: () => key.value, fetchFn }), checkKey: async () => undefined });
      expect(await p.load()).toEqual({ kind: "no-key" });
      p.setKey("nk-1");
      expect(key.value).toBe("nk-1");
      const state = await p.load();
      expect(state).toMatchObject({ kind: "ready", auth: "stored key" });
      if (state.kind !== "ready") throw new Error("not ready");
      expect(state.models).toEqual([
        { value: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", description: undefined, id: "deepseek/deepseek-v4.1-flash", effort: ["low", "high", "max"] },
      ]);

      process.env.NETRA_API_KEY = "env";
      expect(await p.load()).toMatchObject({ auth: "NETRA_API_KEY" });
    } finally {
      if (before === undefined) delete process.env.NETRA_API_KEY;
      else process.env.NETRA_API_KEY = before;
    }
  });
});

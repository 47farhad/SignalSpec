import type { LanguageModelV1 } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { generateStructuredObject, type LLMExecutionContext } from "@/lib/llm/structuredClient";

const mocks = vi.hoisted(() => ({ doGenerate: null as LanguageModelV1["doGenerate"] | null }));

vi.mock("@ai-sdk/google-vertex", () => ({
  createVertex: () => (modelId: string) =>
    new MockLanguageModelV1({
      provider: "google.vertex.chat",
      modelId,
      defaultObjectGenerationMode: "json",
      doGenerate: (opts) => mocks.doGenerate!(opts),
    }),
}));

const VERTEX_CTX: LLMExecutionContext = {
  provider: "vertex",
  apiKey: "",
  modelFast: "gemini-3-flash-preview",
  modelDeep: "gemini-3.1-pro-preview",
  usedFallbackKey: false,
};
const schema = z.object({ signals: z.array(z.string()) });
const base = { ctx: VERTEX_CTX, tier: "fast" as const, schema, system: "sys", prompt: "p", temperature: 0 };
const result = (text: string, finishReason: "stop" | "length") => ({
  text,
  finishReason,
  usage: { promptTokens: 10, completionTokens: 10 },
  rawCall: { rawPrompt: null, rawSettings: {} },
});

describe("generateStructuredObject provider guards (Gemini 3 on Vertex)", () => {
  afterEach(() => {
    mocks.doGenerate = null;
  });

  it("sends Gemini 3's default temperature 1 instead of 0, but keeps 0 for other models", async () => {
    let sentTemperature: number | undefined;
    mocks.doGenerate = async (opts) => {
      sentTemperature = opts.temperature;
      return result('{"signals":["a"]}', "stop");
    };
    await expect(generateStructuredObject(base)).resolves.toEqual({ signals: ["a"] });
    expect(sentTemperature).toBe(1);

    const seen: Array<number | undefined> = [];
    const runner = async <T>(args: { temperature?: number }) => {
      seen.push(args.temperature);
      return { signals: [] } as T;
    };
    await generateStructuredObject({ ...base, runner });
    await generateStructuredObject({
      ...base,
      ctx: { ...VERTEX_CTX, provider: "anthropic", apiKey: "sk-ant-api03-x", modelFast: "claude-haiku-4-5" },
      runner,
    });
    expect(seen).toEqual([1, 0]);
  });

  it("rejects a token-limit cutoff even when the truncated text parses, without retrying", async () => {
    let calls = 0;
    mocks.doGenerate = async () => {
      calls++;
      return result(`{"signals":[]}${" ".repeat(64)}`, "length");
    };
    await expect(generateStructuredObject({ ...base, maxRetries: 2 })).rejects.toMatchObject({
      code: "LLM_OUTPUT_TRUNCATED",
      retryable: false,
    });
    expect(calls).toBe(1);
  });

  it("times out a hung provider call per attempt and does not retry it", async () => {
    let calls = 0;
    mocks.doGenerate = (opts) => {
      calls++;
      return new Promise((_resolve, reject) => {
        opts.abortSignal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })),
        );
      });
    };
    const started = Date.now();
    await expect(
      generateStructuredObject({ ...base, maxRetries: 2, timeoutMs: 50 }),
    ).rejects.toMatchObject({ code: "LLM_TIMEOUT", retryable: false });
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

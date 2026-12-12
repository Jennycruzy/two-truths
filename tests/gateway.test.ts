import { describe, expect, it } from "vitest";
import { buildRequest, parseAnthropic, parseGemini, parseOpenAI } from "../src/lib/gateway";

describe("gateway response parsing", () => {
  it("reads text and tokens from an Anthropic reply", () => {
    const r = parseAnthropic({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 12, output_tokens: 2 } });
    expect(r).toEqual({ text: "ok", tokensIn: 12, tokensOut: 2 });
  });
  it("reads text and tokens from an OpenAI reply", () => {
    const r = parseOpenAI({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 9, completion_tokens: 1 } });
    expect(r).toEqual({ text: "ok", tokensIn: 9, tokensOut: 1 });
  });
  it("reads text and tokens from a Gemini reply", () => {
    const r = parseGemini({ candidates: [{ content: { parts: [{ text: "ok" }] } }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 1 } });
    expect(r).toEqual({ text: "ok", tokensIn: 7, tokensOut: 1 });
  });
  it("returns empty values for empty bodies", () => {
    expect(parseAnthropic(null).text).toBe("");
    expect(parseOpenAI({}).tokensIn).toBe(0);
    expect(parseGemini(undefined).text).toBe("");
  });
});

describe("gateway request building", () => {
  const env = { ANTHROPIC_BASE_URL: "https://a.test", ANTHROPIC_API_KEY: "k1", OPENAI_BASE_URL: "https://o.test", OPENAI_API_KEY: "k2", GOOGLE_GEMINI_BASE_URL: "https://g.test", GEMINI_API_KEY: "k3" };
  it("targets the messages endpoint for Anthropic", () => {
    expect(buildRequest("anthropic", "m", "hi", 10, env).url).toBe("https://a.test/v1/messages");
  });
  it("targets chat completions for OpenAI", () => {
    expect(buildRequest("openai", "m", "hi", 10, env).url).toBe("https://o.test/v1/chat/completions");
  });
  it("puts the model in the Gemini path", () => {
    expect(buildRequest("gemini", "gemini-x", "hi", 10, env).url).toBe("https://g.test/v1beta/models/gemini-x:generateContent");
  });
});

describe("gateway request bodies", () => {
  const env = { GOOGLE_GEMINI_BASE_URL: "https://g.test", GEMINI_API_KEY: "k3", OPENAI_BASE_URL: "https://o.test", OPENAI_API_KEY: "k2", ANTHROPIC_BASE_URL: "https://a.test", ANTHROPIC_API_KEY: "k1" };
  it("sends a user role to Gemini", () => {
    const body = JSON.parse(String(buildRequest("gemini", "m", "hi", 10, env).init.body));
    expect(body.contents[0].role).toBe("user");
    expect(body.generationConfig.maxOutputTokens).toBe(10);
  });
  it("caps OpenAI output with max_completion_tokens", () => {
    const body = JSON.parse(String(buildRequest("openai", "m", "hi", 10, env).init.body));
    expect(body.max_completion_tokens).toBe(10);
  });
  it("sends the key in the provider header", () => {
    const h = buildRequest("anthropic", "m", "hi", 10, env).init.headers as Record<string, string>;
    expect(h["x-api-key"]).toBe("k1");
  });
});

describe("gateway system instructions", () => {
  const env = { ANTHROPIC_BASE_URL: "https://a.test", ANTHROPIC_API_KEY: "k", OPENAI_BASE_URL: "https://o.test", OPENAI_API_KEY: "k", GOOGLE_GEMINI_BASE_URL: "https://g.test", GEMINI_API_KEY: "k" };
  const body = (provider: "anthropic" | "openai" | "gemini", system?: string) =>
    JSON.parse(String(buildRequest(provider, "m", "hello", 10, env, { system }).init.body));

  it("sends a system field to Anthropic", () => expect(body("anthropic", "be brief").system).toBe("be brief"));
  it("sends a system message first to OpenAI", () => {
    expect(body("openai", "be brief").messages).toEqual([{ role: "system", content: "be brief" }, { role: "user", content: "hello" }]);
  });
  it("sends systemInstruction to Gemini", () => expect(body("gemini", "be brief").systemInstruction).toEqual({ parts: [{ text: "be brief" }] }));
  it("leaves the system field out when there is none", () => {
    expect("system" in body("anthropic")).toBe(false);
    expect(body("openai").messages).toEqual([{ role: "user", content: "hello" }]);
    expect("systemInstruction" in body("gemini")).toBe(false);
  });
});

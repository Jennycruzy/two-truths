// Thin client for the Netlify AI Gateway. The gateway injects provider keys and
// base URLs into the function environment; we call each provider API directly.

export type Provider = "anthropic" | "openai" | "gemini";

export interface ModelReply {
  provider: Provider;
  model: string;
  ok: boolean;
  status: number;
  text: string;
  ms: number;
  tokensIn: number;
  tokensOut: number;
  error?: string;
}

interface Env {
  [key: string]: string | undefined;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function parseAnthropic(body: any): Pick<ModelReply, "text" | "tokensIn" | "tokensOut"> {
  const parts: any[] = Array.isArray(body?.content) ? body.content : [];
  const text = parts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("");
  return { text, tokensIn: num(body?.usage?.input_tokens), tokensOut: num(body?.usage?.output_tokens) };
}

export function parseOpenAI(body: any): Pick<ModelReply, "text" | "tokensIn" | "tokensOut"> {
  const text = String(body?.choices?.[0]?.message?.content ?? "");
  return { text, tokensIn: num(body?.usage?.prompt_tokens), tokensOut: num(body?.usage?.completion_tokens) };
}

export function parseGemini(body: any): Pick<ModelReply, "text" | "tokensIn" | "tokensOut"> {
  const parts: any[] = Array.isArray(body?.candidates?.[0]?.content?.parts) ? body.candidates[0].content.parts : [];
  const text = parts.map((p) => String(p?.text ?? "")).join("");
  return {
    text,
    tokensIn: num(body?.usageMetadata?.promptTokenCount),
    // a model that thinks before it answers is billed for the thinking as output
    tokensOut: num(body?.usageMetadata?.candidatesTokenCount) + num(body?.usageMetadata?.thoughtsTokenCount),
  };
}

export interface CallOptions {
  /** A system instruction, sent in each provider's own field. */
  system?: string;
  /** Ask for a JSON object back and keep hidden reasoning short, for the models that reason before they answer. */
  short?: boolean;
}

export function buildRequest(
  provider: Provider,
  model: string,
  prompt: string,
  maxTokens: number,
  env: Env,
  options: CallOptions = {},
): { url: string; init: RequestInit } {
  if (provider === "anthropic") {
    return {
      url: `${env.ANTHROPIC_BASE_URL}/v1/messages`,
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": env.ANTHROPIC_API_KEY ?? "",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          ...(options.system ? { system: options.system } : {}),
          messages: [{ role: "user", content: prompt }],
        }),
      },
    };
  }
  if (provider === "openai") {
    return {
      url: `${env.OPENAI_BASE_URL}/v1/chat/completions`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${env.OPENAI_API_KEY ?? ""}` },
        body: JSON.stringify({
          model,
          max_completion_tokens: maxTokens,
          ...(options.short ? { reasoning_effort: "low", response_format: { type: "json_object" } } : {}),
          messages: [...(options.system ? [{ role: "system", content: options.system }] : []), { role: "user", content: prompt }],
        }),
      },
    };
  }
  return {
    url: `${env.GOOGLE_GEMINI_BASE_URL}/v1beta/models/${model}:generateContent`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY ?? "" },
      body: JSON.stringify({
        ...(options.system ? { systemInstruction: { parts: [{ text: options.system }] } } : {}),
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: maxTokens,
          ...(options.short ? { responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
      }),
    },
  };
}

export async function callModel(
  provider: Provider,
  model: string,
  prompt: string,
  maxTokens: number,
  env: Env,
  options: CallOptions = {},
): Promise<ModelReply> {
  // Every model call costs Netlify credits. Nothing is asked unless the site's environment says calls are on (AI_CALLS_ENABLED=1).
  if ((env.AI_CALLS_ENABLED ?? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.AI_CALLS_ENABLED) !== "1") {
    return { provider, model, ok: false, status: 0, text: "", ms: 0, tokensIn: 0, tokensOut: 0, error: "model calls are paused" };
  }
  const { url, init } = buildRequest(provider, model, prompt, maxTokens, env, options);
  const t0 = Date.now();
  try {
    const res = await fetch(url, init);
    const raw = await res.text();
    const ms = Date.now() - t0;
    let body: any = null;
    try {
      body = JSON.parse(raw);
    } catch {
      /* non-JSON error body */
    }
    if (!res.ok) {
      return { provider, model, ok: false, status: res.status, text: "", ms, tokensIn: 0, tokensOut: 0, error: raw.slice(0, 300) };
    }
    const parsed = provider === "anthropic" ? parseAnthropic(body) : provider === "openai" ? parseOpenAI(body) : parseGemini(body);
    return { provider, model, ok: true, status: res.status, ms, ...parsed };
  } catch (err) {
    return { provider, model, ok: false, status: 0, text: "", ms: Date.now() - t0, tokensIn: 0, tokensOut: 0, error: String(err).slice(0, 300) };
  }
}

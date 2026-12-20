import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERATION_MODEL } from "./rag/models";
import {
  signSpeakToken,
  synthesizeSpeech,
  TTS_MODEL_ID,
  TTS_OUTPUT_FORMAT,
  ttsCacheKey,
  verifySpeakToken,
} from "./tts";

// agent.ts uses TC39 Stage 3 decorators (@callable()), which the workerd V8 in the
// vitest-pool-workers miniflare environment does not support natively. The @cloudflare/vite-plugin
// compiles decorators at build time, but the test pool does not. We mock the entire agent module
// so we only exercise the Hono route layer (which is all this test suite cares about).
// index.ts also imports MAX_OUTPUT_TOKENS from agent.ts (the shared output cap), so the mock must
// expose it too — vitest throws on access to an export the factory omits.
vi.mock("./agent", () => ({ RulesAgent: class {}, MAX_OUTPUT_TOKENS: 600 }));

// The eval routes import retrieve()/retrieveDetailed() directly (they pull in Vectorize + AI
// bindings, remote-only in the workers pool), so mock the module — these tests assert only the
// route guard + plumbing. generateText is mocked so /api/eval/answer never hits Workers AI.
const retrieveMock = vi.hoisted(() => vi.fn());
const retrieveDetailedMock = vi.hoisted(() => vi.fn());
const generateTextMock = vi.hoisted(() => vi.fn());
vi.mock("./rag/retrieve", () => ({
  retrieve: retrieveMock,
  retrieveDetailed: retrieveDetailedMock,
}));
vi.mock("ai", () => ({ generateText: generateTextMock }));
vi.mock("workers-ai-provider", () => ({ createWorkersAI: () => (model: string) => ({ model }) }));

import app from "./index";

function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ELEVENLABS_API_KEY: "test-key",
    TTS_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    ...overrides,
  } as unknown as Env;
}

afterEach(() => vi.unstubAllGlobals());

// ── TTS synthesis (now invoked only by the agent `speak` RPC, not an HTTP route) ─────────────────

describe("synthesizeSpeech", () => {
  it("returns the MP3 as base64 for valid text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })),
    );
    const b64 = await synthesizeSpeech(fakeEnv(), "Each player starts with $1500.");
    expect(b64).toBe(btoa(String.fromCharCode(1, 2, 3)));
  });

  it("sends the text + voice id + flash model + 64kbps stream endpoint to ElevenLabs", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await synthesizeSpeech(fakeEnv(), "hello");
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(call[0])).toContain("wXvR48IpOq9HACltTmt7/stream");
    expect(String(call[0])).toContain(`output_format=${TTS_OUTPUT_FORMAT}`);
    expect(TTS_MODEL_ID).toBe("eleven_flash_v2_5");
    expect(call[1].headers).toMatchObject({ "xi-api-key": "test-key" });
    expect(JSON.parse(call[1].body as string)).toMatchObject({
      text: "hello",
      model_id: "eleven_flash_v2_5",
    });
  });

  it("throws when ElevenLabs returns an error status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 401 })),
    );
    await expect(synthesizeSpeech(fakeEnv(), "hello")).rejects.toThrow(/401/);
  });
});

describe("TTS tokens and cache keys", () => {
  it("computes deterministic cache keys sensitive to text", async () => {
    const a1 = await ttsCacheKey("Roll the dice.");
    const a2 = await ttsCacheKey("Roll the dice.");
    const b = await ttsCacheKey("Draw a card.");
    expect(a1).toMatch(/^tts-cache\/[0-9a-f]{64}\.mp3$/);
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
  });

  it("signs and verifies valid tokens and rejects tampered, wrong-secret, or expired tokens", async () => {
    const token = await signSpeakToken("sec-1", { s: "sess-1", m: "msg-1", exp: 200 });
    expect(await verifySpeakToken("sec-1", token, 150)).toEqual({
      s: "sess-1",
      m: "msg-1",
      exp: 200,
    });
    expect(await verifySpeakToken("wrong-secret", token, 150)).toBeNull();
    expect(await verifySpeakToken("sec-1", token, 201)).toBeNull();
    expect(await verifySpeakToken("sec-1", `${token}x`, 150)).toBeNull();
    expect(await verifySpeakToken("sec-1", "malformed", 150)).toBeNull();
  });
});

describe("GET /api/tts/stream (signed token)", () => {
  function streamEnv(opts: {
    text?: string | null;
    cached?: Uint8Array<ArrayBuffer> | null;
    put?: (key: string, value: ArrayBuffer) => Promise<void>;
  }) {
    const getSpeakableText = vi.fn(async () => opts.text ?? null);
    const put = vi.fn(opts.put ?? (async () => {}));
    const get = vi.fn(async () =>
      opts.cached
        ? {
            body: new Response(opts.cached).body,
            size: opts.cached.byteLength,
          }
        : null,
    );
    const env = fakeEnv({
      RulesAgent: {
        idFromName: vi.fn((name: string) => name),
        get: vi.fn(() => ({ getSpeakableText })),
      },
      RULEBOOKS: { get, put },
    } as unknown as Partial<Env>);
    return { env, getSpeakableText, get, put };
  }

  it("401s when token is missing, invalid, or expired", async () => {
    const { env } = streamEnv({ text: "hello" });
    expect((await app.request("/api/tts/stream", {}, env)).status).toBe(401);
    expect((await app.request("/api/tts/stream?token=bad.sig", {}, env)).status).toBe(401);
    const expired = await signSpeakToken("test-key", { s: "s1", m: "m1", exp: 1 });
    expect((await app.request(`/api/tts/stream?token=${expired}`, {}, env)).status).toBe(401);
  });

  it("404s when the session DO has no speakable text for the message id", async () => {
    const { env } = streamEnv({ text: null });
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = await signSpeakToken("test-key", { s: "s1", m: "missing", exp });
    expect((await app.request(`/api/tts/stream?token=${token}`, {}, env)).status).toBe(404);
  });

  it("serves R2 cache HITs without calling ElevenLabs", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const bytes = new Uint8Array([9, 8, 7, 6]);
    const { env } = streamEnv({ text: "Roll two dice.", cached: bytes });
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = await signSpeakToken("test-key", { s: "s1", m: "m1", exp });

    const res = await app.request(`/api/tts/stream?token=${encodeURIComponent(token)}`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tts-cache")).toBe("HIT");
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("streams MISSes from ElevenLabs and writes the MP3 into R2 cache", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const fetchMock = vi.fn(async () => new Response(bytes, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    let storedKey = "";
    let storedLen = 0;
    const { env, put } = streamEnv({
      text: "Draw two cards.",
      cached: null,
      put: async (key, buf) => {
        storedKey = key;
        storedLen = buf.byteLength;
      },
    });
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = await signSpeakToken("test-key", { s: "s1", m: "m2", exp });

    const res = await app.request(`/api/tts/stream?token=${encodeURIComponent(token)}`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tts-cache")).toBe("MISS");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    await new Promise((r) => setTimeout(r, 10));
    expect(put).toHaveBeenCalledOnce();
    expect(storedKey).toBe(await ttsCacheKey("Draw two cards."));
    expect(storedLen).toBe(5);
  });
});

// ── Eval harness routes (operator-only, secret-gated) ────────────────────────────────────────────

function evalRequest(path: string, body: unknown, env: Env, secretHeader?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secretHeader !== undefined) headers["x-eval-secret"] = secretHeader;
  return app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, env);
}

describe("POST /api/eval/retrieve (secret-gated)", () => {
  beforeEach(() => {
    retrieveDetailedMock.mockReset();
    retrieveDetailedMock.mockResolvedValue({
      passages: [{ chunk: { id: "c1" }, score: 0.8 }],
      candidateIds: ["c1", "c2"],
    });
  });

  it("404s when EVAL_SECRET is unset (endpoint invisible)", async () => {
    const env = fakeEnv({ EVAL_SECRET: undefined } as Partial<Env>);
    const res = await evalRequest(
      "/api/eval/retrieve",
      { gameId: "g1", query: "q" },
      env,
      "anything",
    );
    expect(res.status).toBe(404);
    expect(retrieveDetailedMock).not.toHaveBeenCalled();
  });

  it("404s on a header mismatch", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" } as Partial<Env>);
    const res = await evalRequest("/api/eval/retrieve", { gameId: "g1", query: "q" }, env, "wrong");
    expect(res.status).toBe(404);
    expect(retrieveDetailedMock).not.toHaveBeenCalled();
  });

  it("404s when the header is absent", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" } as Partial<Env>);
    const res = await evalRequest("/api/eval/retrieve", { gameId: "g1", query: "q" }, env);
    expect(res.status).toBe(404);
  });

  it("returns final ids, scores, and the candidate window on the right secret", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" } as Partial<Env>);
    const res = await evalRequest("/api/eval/retrieve", { gameId: "g1", query: "q" }, env, "right");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ final: ["c1"], scores: [0.8], candidates: ["c1", "c2"] });
  });

  it("passes mode 'dense' through to retrieveDetailed for the dense baseline", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" } as Partial<Env>);
    await evalRequest(
      "/api/eval/retrieve",
      { gameId: "g1", query: "q", mode: "dense" },
      env,
      "right",
    );
    expect(retrieveDetailedMock).toHaveBeenCalledWith(
      env,
      "q",
      expect.objectContaining({ gameId: "g1", mode: "dense", reranker: "clef-2-rank" }),
    );
  });

  it("400s on a missing gameId even with the right secret", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" } as Partial<Env>);
    const res = await evalRequest("/api/eval/retrieve", { query: "q" }, env, "right");
    expect(res.status).toBe(400);
  });
});

describe("POST /api/eval/answer (secret-gated)", () => {
  beforeEach(() => {
    retrieveDetailedMock.mockReset();
    retrieveDetailedMock.mockResolvedValue({
      passages: [
        {
          chunk: { id: "c1", text: "Each player starts with $1500." },
          gameName: "Monopoly",
          documentTitle: "Base Game",
          documentKind: "base",
          score: 0.8,
        },
      ],
      candidateIds: ["c1"],
      timings: { embedMs: 1, searchMs: 2, rerankMs: 3, totalMs: 6 },
    });
  });

  it("404s when EVAL_SECRET is unset (endpoint invisible)", async () => {
    const env = fakeEnv({ EVAL_SECRET: undefined } as Partial<Env>);
    const res = await evalRequest(
      "/api/eval/answer",
      { gameId: "g1", query: "q" },
      env,
      "anything",
    );
    expect(res.status).toBe(404);
    expect(retrieveDetailedMock).not.toHaveBeenCalled();
  });

  it("400s on a missing query even with the right secret", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" } as Partial<Env>);
    const res = await evalRequest("/api/eval/answer", { gameId: "g1" }, env, "right");
    expect(res.status).toBe(400);
  });

  it("400s on a model outside the eval allowlist (no model can be driven through)", async () => {
    const aiRun = vi.fn();
    const env = fakeEnv({ EVAL_SECRET: "right", AI: { run: aiRun } } as unknown as Partial<Env>);
    const res = await evalRequest(
      "/api/eval/answer",
      { gameId: "g1", query: "q", model: "@cf/expensive/model" },
      env,
      "right",
    );
    expect(res.status).toBe(400);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it("returns an empty answer when nothing grounds (no model call)", async () => {
    retrieveDetailedMock.mockResolvedValue({
      passages: [],
      candidateIds: [],
      timings: { embedMs: 1, searchMs: 2, rerankMs: 0, totalMs: 3 },
    });
    const aiRun = vi.fn();
    const env = fakeEnv({ EVAL_SECRET: "right", AI: { run: aiRun } } as unknown as Partial<Env>);
    const res = await evalRequest("/api/eval/answer", { gameId: "g1", query: "q" }, env, "right");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      model: GENERATION_MODEL,
      answer: "",
      passages: [],
      latencyMs: 0,
    });
    expect(aiRun).not.toHaveBeenCalled();
  });

  it("answers with the default model and returns the grounding passages", async () => {
    const aiRun = vi.fn(async () => ({ response: "Each player starts with $1500 [1]." }));
    const env = fakeEnv({ EVAL_SECRET: "right", AI: { run: aiRun } } as unknown as Partial<Env>);
    const res = await evalRequest("/api/eval/answer", { gameId: "g1", query: "q" }, env, "right");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      model: GENERATION_MODEL,
      answer: "Each player starts with $1500 [1].",
      passages: ["Each player starts with $1500."],
    });
    expect(aiRun).toHaveBeenCalledOnce();
  });
});

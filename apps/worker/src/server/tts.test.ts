import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GENERATION_MODEL } from "./rag/models";
import {
  signSpeakToken,
  streamSpeech,
  synthesizeSpeech,
  TTS_MODEL_ID,
  TTS_OUTPUT_FORMAT,
  ttsCacheKey,
  ttsTimingsKey,
  verifySpeakToken,
} from "./tts";
import { createJsonObjectSplitter, createTimingsMerger } from "./ttsAlignment";

// agent.ts uses TC39 Stage 3 decorators (@callable()), which the workerd V8 in the
// vitest-pool-workers miniflare environment does not support natively. The @cloudflare/vite-plugin
// compiles decorators at build time, but the test pool does not. We mock the entire agent module
// so we only exercise the Hono route layer (which is all this test suite cares about).
// index.ts also imports MAX_OUTPUT_TOKENS from agent.ts (the shared output cap), so the mock must
// expose it too — vitest throws on access to an export the factory omits.
vi.mock("./agent", () => ({
  RulesAgent: function MockRulesAgent() {},
  MAX_OUTPUT_TOKENS: 600,
}));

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

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** A fake `/stream/with-timestamps` body: one JSON object per line. */
function upstreamBody(...chunks: object[]): string {
  return chunks.map((c) => JSON.stringify(c)).join("\n");
}

const audioBody = (bytes: Uint8Array) => upstreamBody({ audio_base64: b64(bytes) });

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
      vi.fn(async () => new Response(audioBody(new Uint8Array([1, 2, 3])), { status: 200 })),
    );
    const out = await synthesizeSpeech(fakeEnv(), "Each player starts with $1500.");
    expect(out).toBe(btoa(String.fromCharCode(1, 2, 3)));
  });

  it("sends the text + voice id + flash model + 64kbps stream endpoint to ElevenLabs", async () => {
    const fetchMock = vi.fn(
      async () => new Response(audioBody(new Uint8Array([1])), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await synthesizeSpeech(fakeEnv(), "hello");
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toContain("wXvR48IpOq9HACltTmt7/stream/with-timestamps");
    expect(call[0]).toContain(`output_format=${TTS_OUTPUT_FORMAT}`);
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
    put?: (key: string, value: ArrayBuffer | string) => Promise<void>;
    /** The MP3 another request stored while this one was generating. */
    storedMeanwhile?: boolean;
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
      RULEBOOKS: { get, put, head: async () => (opts.storedMeanwhile ? { size: 1 } : null) },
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
    const fetchMock = vi.fn(async () => new Response(audioBody(bytes), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const stored: [string, ArrayBuffer | string][] = [];
    const { env } = streamEnv({
      text: "Draw two cards.",
      cached: null,
      put: async (key, value) => {
        stored.push([key, value]);
      },
    });
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = await signSpeakToken("test-key", { s: "s1", m: "m2", exp });

    const res = await app.request(`/api/tts/stream?token=${encodeURIComponent(token)}`, {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-tts-cache")).toBe("MISS");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    await new Promise((r) => setTimeout(r, 10));
    const key = await ttsCacheKey("Draw two cards.");
    // The sidecar goes first; this upstream sent no alignment, so it is empty.
    expect(stored.map(([k]) => k)).toEqual([ttsTimingsKey(key), key]);
    expect(stored[0]?.[1]).toBe(JSON.stringify({ chars: [], startsMs: [], endsMs: [] }));
    expect(stored[1]?.[1]).toHaveProperty("byteLength", 5);
  });

  it("leaves the pair another request stored first alone", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(audioBody(bytes))),
    );
    const { env, put } = streamEnv({ text: "Pass.", cached: null, storedMeanwhile: true });
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = await signSpeakToken("test-key", { s: "s1", m: "m3", exp });

    const res = await app.request(`/api/tts/stream?token=${encodeURIComponent(token)}`, {}, env);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    await new Promise((r) => setTimeout(r, 10));
    expect(put).not.toHaveBeenCalled();
  });
});

// ── Timestamped upstream parsing and merging ─────────────────────────────────────────────────────

const align = (text: string, starts: number[]) => ({
  characters: Array.from(text),
  character_start_times_seconds: starts,
  character_end_times_seconds: starts.map((s) => s + 0.1),
});

describe("timestamped stream parsing", () => {
  const chunks = [
    { audio_base64: "AQID", alignment: align('a}"', [0, 0.1, 0.2]) },
    { audio_base64: "BAU=", alignment: null, note: "\\{é" },
  ];

  it("reassembles objects cut at every position", () => {
    const body = upstreamBody(...chunks);
    for (let cut = 0; cut <= body.length; cut++) {
      const splitter = createJsonObjectSplitter();
      const out = [...splitter.push(body.slice(0, cut)), ...splitter.push(body.slice(cut))];
      expect(out).toEqual(chunks);
      expect(splitter.unfinished()).toBe(false);
    }
  });

  it("passes audio on from a body delivered one byte at a time, before the body ends", async () => {
    const bytes = new TextEncoder().encode(upstreamBody(...chunks));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent < bytes.length) controller.enqueue(bytes.slice(sent, ++sent));
        else controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    const { audio, timings } = await streamSpeech(fakeEnv(), "hi");
    const reader = audio.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2, 3]));
    expect(sent).toBeLessThan(bytes.length);
    expect((await reader.read()).value).toEqual(new Uint8Array([4, 5]));
    expect((await reader.read()).done).toBe(true);
    expect(timings().chars).toEqual(["a", "}", '"']);
  });

  it.each([
    ["a truncated object", `${audioBody(new Uint8Array([1]))}\n{"audio_base64":"AQ`],
    ["no audio", "not json"],
    ["an error object", upstreamBody({ detail: "quota" })],
  ])("errors the audio stream on %s", async (_name, body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    const { audio } = await streamSpeech(fakeEnv(), "hi");
    await expect(new Response(audio).arrayBuffer()).rejects.toThrow(/ElevenLabs/);
  });
});

describe("merging chunk alignments", () => {
  it("joins times that run on from chunk to chunk, skipping chunks without any", () => {
    const merger = createTimingsMerger();
    merger.add({ alignment: align("ab", [0, 0.5]) });
    merger.add({ alignment: null });
    merger.add({ alignment: align("cd", [1, 1.5]) });
    expect(merger.result().startsMs).toEqual([0, 500, 1000, 1500]);
  });

  it("prefers normalized_alignment and falls back to alignment", () => {
    const merger = createTimingsMerger();
    merger.add({
      alignment: align("3", [0]),
      normalized_alignment: align("three", [0, 0, 0, 0, 0]),
    });
    merger.add({ alignment: align("!", [0.4]), normalized_alignment: null });
    expect(merger.result().chars.join("")).toBe("three!");
  });
});

describe("GET /api/tts/timings", () => {
  const timings = { chars: ["h", "i"], startsMs: [0, 90], endsMs: [90, 200] };

  async function get(
    opts: { sidecar?: object; mp3?: boolean; text?: string | null },
    token?: string,
  ) {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const env = fakeEnv({
      RulesAgent: {
        idFromName: (name: string) => name,
        get: () => ({ getSpeakableText: async () => (opts.text === undefined ? "hi" : opts.text) }),
      },
      RULEBOOKS: {
        head: async () => (opts.mp3 ? { size: 1 } : null),
        get: async (key: string) =>
          opts.sidecar && key.endsWith(".json") ? new Response(JSON.stringify(opts.sidecar)) : null,
      },
    } as unknown as Partial<Env>);
    const exp = Math.floor(Date.now() / 1000) + 60;
    const t = token ?? (await signSpeakToken("test-key", { s: "s1", m: "m1", exp }));
    const res = await app.request(`/api/tts/timings?token=${encodeURIComponent(t)}`, {}, env);
    expect(fetchMock).not.toHaveBeenCalled();
    return res;
  }

  it("returns the sidecar when ready", async () => {
    const res = await get({ sidecar: timings, mp3: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ready", ...timings });
  });

  it.each([
    ["neither object exists", {}],
    ["only a sidecar exists", { sidecar: timings }],
  ])("says pending while %s", async (_name, opts) => {
    const res = await get(opts);
    expect(res.status).toBe(202);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ status: "pending" });
  });

  it.each([
    ["an mp3 cached without timings", { mp3: true }],
    ["an empty sidecar", { mp3: true, sidecar: { chars: [], startsMs: [], endsMs: [] } }],
  ])("says none for %s", async (_name, opts) => {
    const res = await get(opts);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "none" });
  });

  it("401s a bad token and 404s an unknown message", async () => {
    expect((await get({}, "bad.sig")).status).toBe(401);
    expect((await get({ text: null })).status).toBe(404);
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
    const env = fakeEnv({ EVAL_SECRET: undefined });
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
    const env = fakeEnv({ EVAL_SECRET: "right" });
    const res = await evalRequest("/api/eval/retrieve", { gameId: "g1", query: "q" }, env, "wrong");
    expect(res.status).toBe(404);
    expect(retrieveDetailedMock).not.toHaveBeenCalled();
  });

  it("404s when the header is absent", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" });
    const res = await evalRequest("/api/eval/retrieve", { gameId: "g1", query: "q" }, env);
    expect(res.status).toBe(404);
  });

  it("returns final ids, scores, and the candidate window on the right secret", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" });
    const res = await evalRequest("/api/eval/retrieve", { gameId: "g1", query: "q" }, env, "right");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ final: ["c1"], scores: [0.8], candidates: ["c1", "c2"] });
  });

  it("passes mode 'dense' through to retrieveDetailed for the dense baseline", async () => {
    const env = fakeEnv({ EVAL_SECRET: "right" });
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
    const env = fakeEnv({ EVAL_SECRET: "right" });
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
    const env = fakeEnv({ EVAL_SECRET: undefined });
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
    const env = fakeEnv({ EVAL_SECRET: "right" });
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

---
"worker": minor
"operator-scripts": patch
---

Upgrade goblin TTS for lower latency and credit spend, and harden `reenrich` rate-limit handling:

- Switch ElevenLabs TTS to `eleven_flash_v2_5` (~75ms TTFB, 0.5 credits/char) at `mp3_44100_64` (2x smaller payload).
- Stream audio progressively via `GET /api/tts/stream?token=...` authorized by a 60s HMAC-SHA256 token minted in `RulesAgent.speak` (preserving session + message-id gating), with R2 caching (`tts-cache/<sha256>.mp3`) and 50s client URL replay caching. Cached replays skip the daily credit cap.
- Lower `reenrich` default concurrency from 6 to 3 and add a 65s cooldown retry for Workers AI HTTP 429 / `code: 3021`.

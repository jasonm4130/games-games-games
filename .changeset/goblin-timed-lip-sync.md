---
"worker": minor
---

The Goblin's lips now follow the words as well as the sound: speech is generated with ElevenLabs character timings, saved beside each cached MP3 and served from `GET /api/tts/timings`, so bilabials close, "f" tucks the lip and "th" shows the tongue. This also works where the browser will not let the audio be analysed. Audio cached before this change keeps the previous spectrum-driven lips and is not regenerated.

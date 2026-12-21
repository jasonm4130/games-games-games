---
"worker": patch
---

Allow `blob:` in `connect-src` and `img-src` CSP directives so Three.js `GLTFLoader` can decode embedded 2048px JPEG textures inside `goblin-3d.glb` in production.

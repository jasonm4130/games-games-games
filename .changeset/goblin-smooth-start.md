---
"worker": minor
---

Stop the 3D goblin freezing the page the first time it loads. Shaders now compile in the background and textures upload one per frame before the portrait appears, and the head texture is smaller (`goblin-3d-v3.glb`). Phones, tablets, data-saver, mobile-data and slow connections start with the lighter 2.5D portrait; the header switch still offers 3D and the choice stays in the URL.

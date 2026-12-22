"""Repaints the scan's soft, patchy texture as sharp skin, velvet and wool.

    uv run --group detail detail.py

Pictures of the model's bare texture go through Z-Image-Turbo, held to the original layout by its Tile
ControlNet, and are painted back onto the atlas. The results land in `detail/`, which `build.py`
reads; this only needs running again to change the look. Name views to paint them afresh; the rest reuse
the pictures kept from the last run. Downloads 15 GB of Apache-2.0 weights and
wants about 24 GB of memory (tested on Apple silicon).
"""

from __future__ import annotations

import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

import build
import extract as ex
import views

HERE = Path(__file__).parent
OUT = HERE / "detail"
BASE = ("Tongyi-MAI/Z-Image-Turbo", "f332072aa78be7aecdf3ee76d5c247082da564a6")
TILE = ("alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1", "5155fc56d17821007d6f62ac192c09e0f0e72016",
        "Z-Image-Turbo-Fun-Controlnet-Tile-2.1-2601-8steps.safetensors")
DIT = ("unsloth/Z-Image-Turbo-GGUF", "b40f712c569ecfff42f2307dcc43399ae1d71318", "z-image-turbo-Q6_K.gguf")
TEXT = ("unsloth/Qwen3-4B-GGUF", "22c9fc8a8c7700b76a1789366280a6a5a1ad1120", "Qwen3-4B-Q4_K_M.gguf")

FLAT = "Flat even shadowless light, no highlights, plain grey background."
FACE = (
    "Extreme close-up macro photograph of the face of a very old goblin man, looking straight at the camera with "
    "a closed-lip grin. Real human-like skin with an olive green tint, visible pores, fine wrinkles, crow's feet, "
    "broken capillaries, age spots and faint stubble, warm ruddy cheeks and bulbous nose, dry thin brownish lips. "
    "Sharp focus, highly detailed skin texture, 8k photograph. " + FLAT
)


class Painter:
    def __init__(self):
        import torch
        from diffusers import (
            GGUFQuantizationConfig, ZImageControlNetModel, ZImageControlNetPipeline, ZImageTransformer2DModel,
        )
        from huggingface_hub import hf_hub_download, snapshot_download
        from safetensors.torch import load_file
        from transformers import AutoModelForCausalLM

        get = lambda m: hf_hub_download(m[0], m[2], revision=m[1])
        dt, self.torch = torch.bfloat16, torch
        base = snapshot_download(BASE[0], revision=BASE[1],
                                 allow_patterns=["*.json", "vae/*", "tokenizer/*", "scheduler/*"])
        text = get(TEXT)
        tile = ZImageControlNetModel(
            control_layers_places=list(range(0, 30, 2)), control_refiner_layers_places=[0, 1], control_in_dim=33,
            add_control_noise_refiner="control_noise_refiner",
        ).to(dt)
        tile.load_state_dict(load_file(get(TILE)))
        self.pipe = ZImageControlNetPipeline.from_pretrained(
            base,
            controlnet=tile,
            transformer=ZImageTransformer2DModel.from_single_file(
                get(DIT), quantization_config=GGUFQuantizationConfig(compute_dtype=dt),
                config=base, subfolder="transformer", torch_dtype=dt),
            text_encoder=AutoModelForCausalLM.from_pretrained(
                str(Path(text).parent), gguf_file=Path(text).name, dtype=dt).model,
            torch_dtype=dt,
        ).to("mps" if torch.backends.mps.is_available() else "cuda")

    def __call__(self, img, prompt, scale=0.85, seed=7):
        h, w = img.shape[:2]
        return np.array(self.pipe(
            prompt, control_image=Image.fromarray(img.astype(np.uint8)), controlnet_conditioning_scale=scale,
            height=h, width=w, num_inference_steps=8, guidance_scale=0.0,
            generator=self.torch.Generator("cpu").manual_seed(seed),
        ).images[0])


SKIN = "very old goblin skin, olive green with ruddy patches, visible pores and fine wrinkles"
CLOTH = "crushed crimson velvet nightcap with a fine soft nap, stitched hem"
HAIR = "long straight silver grey hair"
WAIST = ("thick moss green boiled wool waistcoat with visible wool fibres, engraved antique brass buttons, "
         "cream linen shirt with a clear linen weave, sewn collar with a mother of pearl button")
SHARP = "Macro product photograph, sharp focus, realistic materials, highly detailed. " + FLAT


def view(name, yaw, pitch, centre, span, *things):
    return views.View(name, yaw, pitch, centre, span, "Photograph of a bust of an old goblin: " + ", ".join(things) + ". " + SHARP)


VIEWS = [
    view("chest", 0, 0, (0.0, -0.58, 0.2), 1.0, WAIST),
    view("sleeve-l", -50, 5, (-0.45, -0.58, 0.0), 0.95, WAIST),
    view("sleeve-r", 50, 5, (0.45, -0.58, 0.0), 0.95, WAIST),
    view("head-l", -50, 0, (-0.25, 0.27, 0.0), 1.0, "a large pointed ear, " + SKIN, HAIR, CLOTH),
    view("head-r", 50, 0, (0.3, 0.27, 0.0), 1.0, "a large pointed ear, " + SKIN, HAIR, CLOTH, "a small brass bell"),
    view("ears", 0, 0, (0.0, 0.33, 0.0), 1.5, "large pointed ears, " + SKIN, HAIR, CLOTH),
    view("side-l", -95, 0, (0.0, 0.3, -0.05), 1.1, "a large pointed ear, " + SKIN, HAIR, CLOTH),
    view("side-r", 95, 0, (0.0, 0.3, -0.05), 1.1, "a large pointed ear, " + SKIN, HAIR, CLOTH, "a small brass bell"),
    view("cap", 0, 22, (0.08, 0.74, 0.0), 1.0, CLOTH, SKIN),
    view("cap-l", -65, 25, (0.0, 0.74, 0.0), 1.0, CLOTH),
    view("cap-r", 65, 25, (0.1, 0.7, 0.0), 1.0, CLOTH, "a small brass bell"),
    view("neck", 0, -12, (0.0, -0.1, 0.2), 0.8, "the chin and neck, " + SKIN, "cream linen collar", HAIR),
]


# Buckles and brooches the model made up: x, y, radius in the view's picture, where the scan stays.
MADE_UP = {
    "sleeve-r": [(652, 215, 75), (586, 430, 125)],
    "head-r": [(590, 640, 120)],
    "side-r": [(308, 540, 100), (775, 430, 150)],
    "cap-r": [(700, 886, 45)],
}


def without_made_up(name, new, shot):
    keep = np.zeros(shot.shape[:2], np.float32)
    for x, y, r in MADE_UP.get(name, []):
        cv2.circle(keep, (x, y), r, 1.0, -1)
    keep = cv2.GaussianBlur(keep, (0, 0), 8)[..., None]
    return new * (1 - keep) + shot * keep


def main():
    OUT.mkdir(exist_ok=True)
    afresh = set(sys.argv[1:])
    painter = None

    def picture(name, img, prompt, scale):
        nonlocal painter
        saved = OUT / f"_{name}.jpg"
        if name not in afresh and saved.exists():
            return np.array(Image.open(saved))
        painter = painter or Painter()
        new = painter(img, prompt, scale)
        Image.fromarray(new).save(saved, quality=95)
        print(name, flush=True)
        return new

    src = ex.load(str(HERE / "source.glb"))
    fm = ex.build_face_map(src)
    face_file = OUT / "face.webp"
    if "face" in afresh or not face_file.exists():
        Image.fromarray(picture("face", fm.rgb, FACE, 0.85)).save(face_file, quality=95)

    head, patch, albedo = build.meshes(src, fm)[:3]
    face_rgb = build.face_textures(fm)[0][..., :3]
    atlas = cv2.resize(albedo, (build.ATLAS, build.ATLAS), interpolation=cv2.INTER_CUBIC)
    texels = views.texel_map(head, build.ATLAS)
    best = np.zeros(atlas.shape[:2], np.float32)
    for v in VIEWS:
        shot, depth = views.shoot(v, [(head, atlas), (patch, face_rgb)])
        new = views.match_colour(picture(v.name, shot, v.prompt, 0.8), shot, depth > -1e8)
        views.paint(v, without_made_up(v.name, new, shot), depth, atlas, texels, best)
    Image.fromarray(atlas).save(OUT / "atlas.webp", quality=93)


if __name__ == "__main__":
    main()

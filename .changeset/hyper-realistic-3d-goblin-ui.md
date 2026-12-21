---
"worker": minor
---

Rebuild the Parlour UI with a hyper-realistic 3D Rules Goblin diorama, dynamic long-TTL starter questions, and stricter maintainability tooling:

- Default to the experimental 3D Rules Goblin bust (`goblin-3d.glb`, 65k faces, 2048px TPS-projected PBR albedo/normal/metallicRoughness maps) seated inside a miniature 3D parlour diorama (sculpted Victorian pedestal, emerald cased-glass banker's lamp with beaded pull-chain and volumetric light cone, curved illuminated rulebook with turning page, gold-pipped rounded d6, gemstone d20/d8, coins, wax seal, candlelit library backdrop, selective MSAA bloom, and GPU vertex/fragment rig with ear SSS, velvet sheen, blink-fading wet corneal catchlights, and drag-to-orbit camera).
- Keep the WebGL 2.5D depth-parallax portrait available via the masthead `2.5D | 3D` segmented toggle (`?goblin=25d` / `?goblin=3d`).
- Rebuild the game archive and parchment ruling ledger with Tailwind CSS v4, strict `<LazyMotion features={domMax} strict>`, Radix UI, 15 bespoke game medallion badges, ambient tabletop particles, tactile foley audio, gilded headings, cursor-tracking folio cards, and live amplitude-driven equalizer bars.
- Add `GET /api/games/:id/starters` for dynamically generated, long-TTL R2-cached starter questions with HyPE/default fallbacks.
- Split server/client TypeScript configs, enforce type-aware `oxlint --deny-warnings` + `oxfmt`, split Worker route modules, add client tests (`happy-dom` + Testing Library), and run `pnpm build` in CI.

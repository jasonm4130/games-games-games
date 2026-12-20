// Optional Worker secrets declared outside wrangler-generated env.d.ts so `pnpm types`
// succeeds identically even on a fresh checkout with no local `.dev.vars`.
interface __BaseEnv_Env {
  ELEVENLABS_API_KEY: string;
  EVAL_SECRET: string;
}

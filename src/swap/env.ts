// Wires the swap code to the Worker's settings, secrets and database.
import { createAction, phantomBrowseLink, ACTION_TTL_MS } from "../actions/store";
import { coinGeckoFromEnv } from "../clients/coingecko";
import { heliusFromEnv } from "../clients/helius";
import { jupiterFromEnv } from "../clients/jupiter";
import type { ExecDeps } from "./execute";
import { guardLimits, swapMode, type SwapDeps, type SwapLink, type SwapPayload } from "./prepare";

/** For the prepare_swap tool: links are real one-time actions for this user. */
export function swapDepsFromEnv(env: Env, userId: string, now: () => number): SwapDeps {
  return {
    mode: swapMode(env),
    jupiter: jupiterFromEnv(env),
    practiceRpc: devnetOrNull(env),
    limits: guardLimits(env),
    createLink: (payload) => createSwapLink(env, userId, payload, now()),
  };
}

/** For /build and /submit on the approve page. */
export function execDepsFromEnv(env: Env): ExecDeps {
  return {
    mode: swapMode(env),
    cg: coinGeckoFromEnv(env),
    jupiter: jupiterFromEnv(env),
    practiceRpc: heliusFromEnv(env, "devnet"),
    liveRpc: heliusFromEnv(env, "mainnet-beta"),
    limits: guardLimits(env),
  };
}

export async function createSwapLink(
  env: Env,
  userId: string,
  payload: SwapPayload,
  now: number,
): Promise<SwapLink & { token: string }> {
  const { token } = await createAction(env.DB, {
    userId,
    kind: "swap",
    payload: payload as unknown as Record<string, unknown>,
    now,
    ttlMs: ACTION_TTL_MS,
  });
  const base = new URL(env.PUBLIC_BASE_URL);
  const page = new URL(`/a/${token}`, base).toString();
  return {
    token,
    phoneLink: phantomBrowseLink(page, base.origin),
    computerLink: page,
    expiresInMinutes: ACTION_TTL_MS / 60_000,
  };
}

/** The practice balance check is skipped (not failed) when Helius isn't set up. */
function devnetOrNull(env: Env) {
  try {
    return heliusFromEnv(env, "devnet", { timeoutMs: 4_000, maxRetries: 0 });
  } catch {
    return null;
  }
}

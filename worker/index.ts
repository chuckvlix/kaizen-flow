export interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: AssetFetcher;
  SUPABASE_URL?: string;
  SUPABASE_KEY?: string;
}

export interface ScheduledControllerLike {
  cron: string;
  scheduledTime: number;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface KeepaliveResult {
  ok: boolean;
  status: number;
  skipped?: boolean;
}

/**
 * Send a lightweight read query to `public.app_health` every few days so a
 * free-tier Supabase project does not pause due to inactivity.
 */
export async function runSupabaseKeepalive(
  env: WorkerEnv,
  cron: string,
): Promise<KeepaliveResult> {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const apiKey = env.SUPABASE_KEY?.trim();

  if (!baseUrl || !apiKey) {
    console.log(
      JSON.stringify({
        event: 'supabase_keepalive_skipped',
        cron,
        reason: 'missing_supabase_env',
      }),
    );
    return { ok: false, status: 0, skipped: true };
  }

  const startedAt = Date.now();
  try {
    const res = await fetch(`${baseUrl}/rest/v1/app_health?select=id,status&limit=1`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    });
    await res.body?.cancel();

    const payload = {
      event: 'supabase_keepalive',
      cron,
      ok: res.ok,
      status: res.status,
      durationMs: Date.now() - startedAt,
    };
    if (res.ok) {
      console.log(JSON.stringify(payload));
    } else {
      console.error(JSON.stringify(payload));
    }
    return { ok: res.ok, status: res.status };
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'supabase_keepalive_error',
        cron,
        durationMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : 'Unknown fetch error',
      }),
    );
    return { ok: false, status: 0 };
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/health') {
      const body =
        request.method === 'HEAD'
          ? null
          : JSON.stringify({
              ok: true,
              service: 'kaizen-flow',
              timestamp: new Date().toISOString(),
            });
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(
    controller: ScheduledControllerLike,
    env: WorkerEnv,
    ctx: ExecutionContextLike,
  ): Promise<void> {
    ctx.waitUntil(runSupabaseKeepalive(env, controller.cron));
  },
};

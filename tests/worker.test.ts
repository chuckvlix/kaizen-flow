import { afterEach, describe, expect, test } from 'bun:test';
import worker, { runSupabaseKeepalive, type WorkerEnv } from '../worker/index.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function createEnv(overrides: Partial<WorkerEnv> = {}): {
  env: WorkerEnv;
  assetRequests: string[];
} {
  const assetRequests: string[] = [];
  const env: WorkerEnv = {
    ASSETS: {
      async fetch(req: Request): Promise<Response> {
        assetRequests.push(new URL(req.url).pathname);
        return new Response('asset-ok', { status: 200 });
      },
    },
    ...overrides,
  };
  return { env, assetRequests };
}

describe('Cloudflare Worker fetch & keepalive cron', () => {
  test('serves /health JSON with no-store and forwards other routes to ASSETS', async () => {
    const { env, assetRequests } = createEnv();

    const healthRes = await worker.fetch(new Request('https://kaizen.example.com/health'), env);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('Cache-Control')).toBe('no-store');
    const body = (await healthRes.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('kaizen-flow');
    expect(assetRequests).toHaveLength(0);

    const headRes = await worker.fetch(
      new Request('https://kaizen.example.com/health', { method: 'HEAD' }),
      env,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Cache-Control')).toBe('no-store');
    expect(headRes.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(await headRes.text()).toBe('');
    expect(assetRequests).toHaveLength(0);

    const spaRes = await worker.fetch(new Request('https://kaizen.example.com/goals'), env);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toBe('asset-ok');
    expect(assetRequests).toEqual(['/goals']);
  });

  test('scheduled keepalive pings Supabase app_health via ctx.waitUntil', async () => {
    const sent: Array<{ url: string; apikey: string | null; auth: string | null }> = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      sent.push({
        url: String(url),
        apikey: headers.get('apikey'),
        auth: headers.get('Authorization'),
      });
      return new Response(JSON.stringify([{ id: 1, status: 'ok' }]), { status: 200 });
    }) as typeof fetch;

    const { env } = createEnv({
      SUPABASE_URL: 'https://demo.supabase.co/',
      SUPABASE_KEY: 'sb-pub-key',
    });

    const awaited: Promise<unknown>[] = [];
    await worker.scheduled(
      { cron: '0 9 */3 * *', scheduledTime: 1790000000000 },
      env,
      { waitUntil: (p) => awaited.push(p) },
    );
    expect(awaited).toHaveLength(1);
    const result = (await awaited[0]) as { ok: boolean; status: number };
    expect(result).toEqual({ ok: true, status: 200 });
    expect(sent).toEqual([
      {
        url: 'https://demo.supabase.co/rest/v1/app_health?select=id,status&limit=1',
        apikey: 'sb-pub-key',
        auth: 'Bearer sb-pub-key',
      },
    ]);
  });

  test('keepalive degrades gracefully on missing env, HTTP 500, and network failures', async () => {
    const { env: emptyEnv } = createEnv();
    expect(await runSupabaseKeepalive(emptyEnv, '0 9 */3 * *')).toEqual({
      ok: false,
      status: 0,
      skipped: true,
    });

    const { env } = createEnv({
      SUPABASE_URL: 'https://demo.supabase.co',
      SUPABASE_KEY: 'sb-pub-key',
    });

    globalThis.fetch = (async () => new Response('Server error', { status: 500 })) as typeof fetch;
    expect(await runSupabaseKeepalive(env, '0 9 */3 * *')).toEqual({
      ok: false,
      status: 500,
    });

    globalThis.fetch = (async () => {
      throw new Error('Network unreachable');
    }) as unknown as typeof fetch;
    expect(await runSupabaseKeepalive(env, '0 9 */3 * *')).toEqual({
      ok: false,
      status: 0,
    });
  });
});

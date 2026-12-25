import { getTime } from '../../../lib/time-service.js';

// NTS needs raw TLS and UDP sockets, which the Edge runtime does not have.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Takes no input: the server list is fixed in lib/time-service.js.
export async function GET() {
  const started = performance.now();
  const result = await getTime();
  return Response.json({ ...result, tookMs: performance.now() - started }, {
    status: result.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}

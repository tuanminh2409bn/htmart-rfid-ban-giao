import { NextRequest, NextResponse } from 'next/server';
import { packingTrialOrigin } from '@/components/packing/preview/packingPreviewGate';
import { isValidIdentifier } from '@/lib/dependencies';

type Context = { params: Promise<{ receiptId: string; action: string }> };
const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };

async function forward(request: NextRequest, { params }: Context) {
  const backend = packingTrialOrigin();
  const host = request.headers.get('host') ?? '';
  if (!backend || !/^127\.0\.0\.1(?::\d{1,5})?$/.test(host)) {
    return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404, headers });
  }
  const { receiptId, action } = await params;
  const post = request.method === 'POST';
  if (!isValidIdentifier(receiptId) || (post ? !['check', 'confirm', 'handover'].includes(action) : action !== 'status')) {
    return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404, headers });
  }
  if (post && request.headers.get('origin') !== `http://${host}`) {
    return NextResponse.json({ code: 'FORBIDDEN' }, { status: 403, headers });
  }
  const authorization = request.headers.get('authorization');
  if (!authorization) {
    return NextResponse.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  }

  const options: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
    ...(post && { body: request.body, duplex: 'half' }),
  };
  try {
    const path = `/internal/packing-trial/receipts/${receiptId}${post ? '/' + action : ''}`;
    const result = await fetch(backend + path, options);
    return new NextResponse(result.body, { status: result.status, headers });
  } catch {
    return NextResponse.json({ code: 'BACKEND_UNREACHABLE' }, { status: 502, headers });
  }
}

export const GET = forward;
export const POST = forward;

import { NextRequest, NextResponse } from 'next/server';
import { isValidIdentifier } from '@/lib/dependencies';
import { packingBridgePort } from '@/components/packing/preview/packingPreviewGate';

const noStore = { 'Cache-Control': 'no-store' };

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ warehouseId: string; receiptId: string }> },
) {
  const port = packingBridgePort();
  const host = request.headers.get('host') ?? '';
  if (!port || !/^127\.0\.0\.1(?::\d{1,5})?$/.test(host)) {
    return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404, headers: noStore });
  }
  if (request.headers.get('origin') !== `http://${host}`) {
    return NextResponse.json({ code: 'FORBIDDEN' }, { status: 403, headers: noStore });
  }
  const authorization = request.headers.get('authorization');
  if (!authorization) {
    return NextResponse.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStore });
  }
  const { warehouseId, receiptId } = await params;
  if (!isValidIdentifier(warehouseId) || !isValidIdentifier(receiptId)) {
    return NextResponse.json({ code: 'INVALID_ID' }, { status: 400, headers: noStore });
  }

  try {
    const upstream = await fetch(`http://127.0.0.1:${port}/read/${warehouseId}/${receiptId}`, {
      method: 'POST',
      headers: { Authorization: authorization },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(42_000)]),
    });
    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: { ...noStore, 'Content-Type': 'application/json' },
    });
  } catch {
    return NextResponse.json({ code: 'PACKING_READER_UNAVAILABLE' }, { status: 502, headers: noStore });
  }
}

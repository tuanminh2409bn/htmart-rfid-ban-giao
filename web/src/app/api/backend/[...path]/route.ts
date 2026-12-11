import { NextRequest, NextResponse } from 'next/server';

const DEFAULT_API_ORIGIN = 'http://127.0.0.1:3030';
const UPSTREAM_TIMEOUT_MS = 14_000;

function resolveUpstreamUrl(segments: string[], search: string): string | null {
  if (!segments.length) return null;
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')) {
      return null;
    }
  }
  const baseOrigin = (process.env.HTMART_API_ORIGIN || DEFAULT_API_ORIGIN).replace(/\/+$/, '');
  const encodedPath = segments.map((part) => encodeURIComponent(part)).join('/');
  return `${baseOrigin}/${encodedPath}${search}`;
}

async function forwardRequest(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  const { path } = await context.params;
  const upstreamUrl = resolveUpstreamUrl(path, request.nextUrl.search);
  if (!upstreamUrl) {
    return NextResponse.json(
      { code: 'NOT_FOUND' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const headers = new Headers();
  const authorization = request.headers.get('authorization');
  if (authorization) {
    headers.set('Authorization', authorization);
  }
  const contentType = request.headers.get('content-type');
  if (contentType) {
    headers.set('Content-Type', contentType);
  }
  const accept = request.headers.get('accept');
  if (accept) {
    headers.set('Accept', accept);
  }

  let body: ArrayBuffer | undefined;
  if (request.method === 'POST') {
    body = await request.arrayBuffer();
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    const responseHeaders = new Headers();
    const upstreamType = upstream.headers.get('content-type');
    if (upstreamType) {
      responseHeaders.set('Content-Type', upstreamType);
    }
    const disposition = upstream.headers.get('content-disposition');
    if (disposition) {
      responseHeaders.set('Content-Disposition', disposition);
    }
    if (upstream.headers.get('x-htmart-license') === 'expired') responseHeaders.set('X-HTMart-License', 'expired');
    responseHeaders.set('Cache-Control', 'no-store');

    const payload = await upstream.arrayBuffer();
    return new NextResponse(payload, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return NextResponse.json(
      { code: 'BACKEND_UNREACHABLE' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return forwardRequest(request, context);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return forwardRequest(request, context);
}

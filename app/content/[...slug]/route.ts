import { NextRequest, NextResponse } from 'next/server';

const PASSTHROUGH_HEADERS = [
  'content-type',
  'content-length',
  'content-disposition',
  'etag',
  'last-modified'
] as const;

const CACHE_CONTROL = 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400';

function isValidSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') return false;
  if (segment.includes('\\') || segment.includes('\0') || segment.includes('/')) return false;
  return true;
}

async function proxyGhostContent(
  request: NextRequest,
  context: { params: Promise<{ slug: string[] }> },
  method: 'GET' | 'HEAD'
) {
  const ghostUrl = process.env.GHOST_URL?.replace(/\/+$/, '');
  if (!ghostUrl) {
    return NextResponse.json({ error: 'Ghost origin not configured' }, { status: 500 });
  }

  const { slug } = await context.params;
  if (!Array.isArray(slug) || slug.length === 0 || !slug.every(isValidSegment)) {
    return NextResponse.json({ error: 'Invalid path' }, { status: 400 });
  }

  const encodedPath = slug.map((s) => encodeURIComponent(s)).join('/');
  const upstreamUrl = `${ghostUrl}/content/${encodedPath}`;

  const upstreamHeaders: Record<string, string> = {};
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    upstreamHeaders['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
    upstreamHeaders['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
  }

  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch) upstreamHeaders['If-None-Match'] = ifNoneMatch;

  const ifModifiedSince = request.headers.get('if-modified-since');
  if (ifModifiedSince) upstreamHeaders['If-Modified-Since'] = ifModifiedSince;

  const upstream = await fetch(upstreamUrl, {
    method,
    headers: upstreamHeaders,
    redirect: 'manual'
  });

  if (upstream.status === 304) {
    return new NextResponse(null, {
      status: 304,
      headers: { 'Cache-Control': CACHE_CONTROL }
    });
  }

  if (!upstream.ok) {
    return new NextResponse(null, { status: upstream.status === 404 ? 404 : 502 });
  }

  const responseHeaders = new Headers();
  for (const name of PASSTHROUGH_HEADERS) {
    const val = upstream.headers.get(name);
    if (val) responseHeaders.set(name, val);
  }
  responseHeaders.set('Cache-Control', CACHE_CONTROL);
  responseHeaders.set('X-Content-Type-Options', 'nosniff');

  return new NextResponse(method === 'HEAD' ? null : upstream.body, {
    status: 200,
    headers: responseHeaders
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  return proxyGhostContent(request, context, 'GET');
}

export async function HEAD(
  request: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  return proxyGhostContent(request, context, 'HEAD');
}

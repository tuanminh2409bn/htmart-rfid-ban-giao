export function isPackingPreviewEnabled(): boolean {
  return process.env.NODE_ENV === 'development';
}

export function packingBridgePort(): number | null {
  const port = Number(process.env.HTMART_PACKING_BRIDGE_PORT);
  return isPackingPreviewEnabled() && Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

export function packingTrialOrigin(): string | null {
  if (!isPackingPreviewEnabled() || process.env.HTMART_PACKING_TRIAL !== '1') return null;
  try {
    const upstream = new URL(process.env.HTMART_API_ORIGIN || 'http://127.0.0.1:3030');
    return upstream.protocol === 'http:' && upstream.hostname === '127.0.0.1' &&
      upstream.href === upstream.origin + '/' ? upstream.origin : null;
  } catch {
    return null;
  }
}

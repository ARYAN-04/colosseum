/**
 * Tiny typed view of the signalling protocol spoken by the Go router.
 *
 * The router only forwards these JSON messages and never inspects WebRTC
 * payloads, so this shape is the whole contract between app and server.
 */
export interface SignalMessage {
  type: string;
  from?: string;
  peer?: string;
  seat?: number;
  sdp?: string;
  candidate?: RTCIceCandidateInit;
  message?: string;
  code?: string;
}

/** `/ws` on whatever origin served this page, upgraded to the page's scheme. */
export function signalUrl(query: string): string {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}/ws${query}`;
}

export function parseSignal(data: unknown): SignalMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (!parsed || typeof parsed !== 'object') return null;
    const type = (parsed as { type?: unknown }).type;
    return typeof type === 'string' ? (parsed as SignalMessage) : null;
  } catch {
    return null;
  }
}

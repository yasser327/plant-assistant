// Which requests the server answers. The server listens on this computer only, and it answers a request only
// when its Host header names one of the server's own addresses. A page whose DNS name was rebound to this
// computer sends its own name as Host, so it is refused, as the MCP specification asks of a server
// (Transports, Streamable HTTP, Security Warning). A browser's Origin, when it sends one, must be the same
// address, since this server serves its own page and allows no other site.

export function allowedHosts(port, extra = '') {
  const own = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];
  return new Set([...own, ...extra.split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)]);
}

// A refusal's status and reason, or null when the request may go on.
export function refusalOf(headers, hosts) {
  const host = typeof headers.host === 'string' ? headers.host.toLowerCase() : '';
  if (!hosts.has(host)) {
    return { status: 421, reason: `This server does not answer for the host ${JSON.stringify(headers.host ?? '')}.` };
  }
  const origin = headers.origin;
  if (typeof origin === 'string') {
    let originHost = null;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      // An Origin that is not a URL, such as "null" from a sandboxed frame, is refused below.
    }
    if (originHost === null || !hosts.has(originHost)) {
      return { status: 403, reason: `This server does not answer pages from ${origin}.` };
    }
  }
  return null;
}

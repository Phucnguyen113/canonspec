// A dependency-free MCP client over HTTP. It is shipped on its own in the canonspec-sync package,
// so it may import only node: built-ins, never anything else from the CLI.

// Yields each JSON-RPC message in an SSE body: the data: lines of an event, joined, re-serialized
// so it fits on one line.
export async function* sseMessages(body) {
  let buffer = '';
  let data = [];
  const decoder = new TextDecoder();
  const dispatch = function* () {
    if (data.length) yield JSON.parse(data.join('\n'));
    data = [];
  };
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.search(/\r?\n/)) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + (buffer[newline] === '\r' ? 2 : 1));
      if (line === '') yield* dispatch();
      else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
  yield* dispatch();
}

// A failed call. `kind` says what went wrong: 'unreachable' (no answer), 'unauthorized' (401/403),
// 'server' (any other bad answer) or 'tool' (the tool ran and reported an error). The message
// never contains the key.
export class McpHttpError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = 'McpHttpError';
    this.kind = kind;
  }
}

// Calls one MCP tool (stateless: no session handshake is needed) and returns its structured result.
// `timeoutMs` bounds the whole request; a slow tool (export_spec_files on a large project) raises it.
export async function callMcpTool({ endpoint, key }, name, args = {}, fetchImpl = fetch, { timeoutMs = 60_000 } = {}) {
  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') {
      throw new McpHttpError('unreachable', `${endpoint} did not answer within ${timeoutMs / 1000} s`);
    }
    // Only the error code is reported: a fetch error's own text could echo request details.
    const code = err?.cause?.code ?? err?.code ?? err?.name ?? 'error';
    throw new McpHttpError('unreachable', `could not reach ${endpoint} (${code})`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new McpHttpError('unauthorized', `the server refused the key (${res.status})`);
  }
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).replaceAll(key, '***').trim();
    throw new McpHttpError('server', `the server answered ${res.status}${text ? `: ${text}` : ''}`);
  }
  let reply;
  try {
    if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      for await (const message of sseMessages(res.body)) if (message.id === 1) reply = message;
    } else {
      reply = await res.json();
    }
  } catch {
    throw new McpHttpError('server', 'the server sent a reply that could not be read');
  }
  if (!reply) throw new McpHttpError('server', 'the server ended the response without answering');
  if (reply.error) throw new McpHttpError('server', String(reply.error.message ?? 'the server reported an error'));
  const { result } = reply;
  if (result?.isError) {
    throw new McpHttpError('tool', result.content?.map((c) => c.text).join(' ') || `${name} failed`);
  }
  try {
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  } catch {
    throw new McpHttpError('server', `${name} returned a result that is not JSON`);
  }
}

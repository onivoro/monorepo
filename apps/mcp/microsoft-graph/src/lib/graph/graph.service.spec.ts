import assert from 'node:assert/strict';
import { GraphError, GraphService } from './graph.service';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function setup(responses: Response[]) {
  const calls: { url: string; init: any }[] = [];
  const tokens: boolean[] = [];
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return responses.shift()!;
  }) as typeof fetch;
  const auth = {
    getToken: async (force = false) => (
      tokens.push(force),
      force ? 'fresh' : 'cached'
    ),
    session: async () => ({
      id: 'me',
      tenantId: 't',
      username: 'u@x',
      scopes: ['User.Read'],
    }),
  };
  return { graph: new GraphService(auth as any), calls, tokens };
}

const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers,
  });

test('builds v1.0 URLs with encoded OData options', async () => {
  const { graph, calls } = setup([json(200, { value: [] })]);
  await graph.request('GET', '/me/chats', {
    query: { $top: 5, $filter: "a eq 'b c'", skip: undefined },
  });
  assert.equal(
    calls[0].url,
    "https://graph.microsoft.com/v1.0/me/chats?$top=5&$filter=a%20eq%20'b%20c'",
  );
  assert.equal(calls[0].init.headers.Authorization, 'Bearer cached');
});

test('never sends the token to another host', async () => {
  const { graph, calls } = setup([]);
  await assert.rejects(
    graph.request('GET', 'https://graph.microsoft.com.evil.example/v1.0/me'),
    /non-Graph URL/,
  );
  assert.equal(calls.length, 0);
});

test('a 401 forces one token refresh', async () => {
  const { graph, calls, tokens } = setup([
    json(401, {}),
    json(200, { ok: true }),
  ]);
  assert.deepEqual(await graph.request('GET', '/me'), { ok: true });
  assert.deepEqual(tokens, [false, true]);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer fresh');
});

test('throttling is retried after Retry-After', async () => {
  const { graph, calls } = setup([
    json(429, {}, { 'retry-after': '0.01' }),
    json(204, undefined),
  ]);
  assert.equal(
    await graph.request('POST', '/x', { body: { a: 1 } }),
    undefined,
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.body, '{"a":1}');
});

test('a 403 names the missing scope and what was granted', async () => {
  const { graph } = setup([
    json(403, {
      error: { code: 'Forbidden', message: 'Missing scope permissions' },
    }),
  ]);
  await assert.rejects(
    graph.request('GET', '/me/chats', { feature: 'read chats' }),
    (error: GraphError) => {
      assert.equal(error.status, 403);
      assert.match(error.message, /Granted scopes: User\.Read\./);
      assert.match(
        error.message,
        /needs one of: Chat\.ReadWrite, Chat\.Read\./,
      );
      assert.match(
        error.message,
        /app-mcp-microsoft-graph login --scopes Chat\.ReadWrite/,
      );
      return true;
    },
  );
});

test('paged follows nextLink up to the cap', async () => {
  const { graph, calls } = setup([
    json(200, {
      value: [1, 2],
      '@odata.nextLink':
        'https://graph.microsoft.com/v1.0/me/chats?$skiptoken=x',
    }),
    json(200, { value: [3, 4] }),
  ]);
  assert.deepEqual(
    await graph.paged('/me/chats', { query: { $top: 2 } }, 3),
    [1, 2, 3],
  );
  assert.equal(
    calls[1].url,
    'https://graph.microsoft.com/v1.0/me/chats?$skiptoken=x',
  );
});

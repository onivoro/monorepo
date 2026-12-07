import 'reflect-metadata';
import assert from 'node:assert/strict';
import { GraphError } from './graph.service';
import { ResolverService } from './resolver.service';

const dana = {
  id: '11111111-2222-3333-4444-555555555555',
  displayName: 'Dana Smith',
  mail: 'dana@example.com',
  userPrincipalName: 'dsmith@example.com',
};

function setup(handler: (path: string, options: any) => unknown) {
  const calls: { path: string; options: any }[] = [];
  const graph = {
    request: async (_method: string, path: string, options: any) => {
      calls.push({ path, options });
      return handler(path, options);
    },
  };
  return { resolver: new ResolverService(graph as any), calls };
}

test('resolvePerson accepts an email or ID, which never matches the display name', async () => {
  const { resolver } = setup(() => dana);
  assert.equal(
    (await resolver.resolvePerson('dsmith@example.com')).displayName,
    'Dana Smith',
  );
  assert.equal(
    (await resolver.resolvePerson(dana.id)).displayName,
    'Dana Smith',
  );
});

test('an email that is not the sign-in name falls back to a mail filter', async () => {
  const { resolver, calls } = setup((path) => {
    if (path.startsWith('/users/'))
      throw new GraphError(404, 'Request_ResourceNotFound', 'not found');
    return { value: [dana] };
  });
  assert.equal((await resolver.resolvePerson('dana@example.com')).id, dana.id);
  assert.equal(calls[1].path, '/users');
  assert.equal(calls[1].options.query.$filter, "mail eq 'dana@example.com'");
});

test('an unknown email or ID is reported, not swallowed', async () => {
  const missing = setup((path) => {
    if (path.startsWith('/users/'))
      throw new GraphError(404, 'Request_ResourceNotFound', 'not found');
    return { value: [] };
  });
  await assert.rejects(
    missing.resolver.resolvePerson("o'brien@example.com"),
    /No person matches/,
  );
  assert.equal(
    missing.calls[1].options.query.$filter,
    "mail eq 'o''brien@example.com'",
  );
  await assert.rejects(missing.resolver.resolvePerson(dana.id), /not found/);
  assert.equal(missing.calls.length, 3);
});

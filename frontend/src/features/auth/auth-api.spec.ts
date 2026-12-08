import { afterEach, expect, it, vi } from 'vitest';
import { getSession, signIn, signOut } from './auth-api';

const account = {
  id: 'account-id',
  email: 'person@example.test',
  role: 'user',
};
const credentials = { email: account.email, password: crypto.randomUUID() };

afterEach(() => vi.unstubAllGlobals());

it('signs in an admin account through the same-origin API', async () => {
  const admin = { ...account, role: 'admin' };
  const fetch = vi.fn().mockResolvedValue(Response.json(admin));
  vi.stubGlobal('fetch', fetch);

  await expect(signIn(credentials)).resolves.toEqual(admin);
  expect(fetch).toHaveBeenCalledWith(
    '/api/auth/sign-in',
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
    }),
  );
});

it('distinguishes invalid credentials from a missing or revoked session', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(() => new Response(null, { status: 401 })),
  );
  await expect(signIn(credentials)).rejects.toMatchObject({
    kind: 'invalid-credentials',
  });
  await expect(getSession()).resolves.toBeNull();
});

it('treats a failed session check as unavailable', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
  );
  await expect(getSession()).rejects.toMatchObject({ kind: 'unavailable' });
});

it('rejects a malformed identity', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(Response.json({ ...account, role: 'other' })),
  );
  await expect(getSession()).rejects.toMatchObject({ kind: 'unavailable' });
});

it('allows retrying an unconfirmed sign-out', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);

  await expect(signOut()).rejects.toMatchObject({ kind: 'unavailable' });
  await expect(signOut()).rejects.toMatchObject({ kind: 'unavailable' });
  await expect(signOut()).resolves.toBeUndefined();
  expect(fetch).toHaveBeenLastCalledWith(
    '/api/auth/sign-out',
    expect.objectContaining({
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
    }),
  );
});

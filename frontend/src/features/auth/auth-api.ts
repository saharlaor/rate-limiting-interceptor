export interface Account {
  id: string;
  email: string;
  role: 'admin' | 'user';
}

export interface Credentials {
  email: string;
  password: string;
}

export class AuthError extends Error {
  constructor(
    readonly kind: 'invalid-credentials' | 'invalid-input' | 'unavailable',
  ) {
    super(kind);
  }
}

async function request(path: 'sign-in' | 'me' | 'sign-out', init: RequestInit) {
  try {
    return await fetch(`/api/auth/${path}`, {
      ...init,
      credentials: 'same-origin',
      redirect: 'error',
    });
  } catch {
    throw new AuthError('unavailable');
  }
}

async function readAccount(response: Response): Promise<Account> {
  if (response.status === 200) {
    const account: unknown = await response.json().catch(() => null);
    if (
      account &&
      typeof account === 'object' &&
      'id' in account &&
      typeof account.id === 'string' &&
      account.id.length > 0 &&
      'email' in account &&
      typeof account.email === 'string' &&
      account.email.length > 0 &&
      'role' in account &&
      (account.role === 'admin' || account.role === 'user')
    ) {
      return { id: account.id, email: account.email, role: account.role };
    }
  }

  throw new AuthError('unavailable');
}

export async function signIn(credentials: Credentials): Promise<Account> {
  const response = await request('sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: credentials.email.trim(),
      password: credentials.password,
    }),
  });
  if (response.status === 401) throw new AuthError('invalid-credentials');
  if (response.status === 400) throw new AuthError('invalid-input');
  return readAccount(response);
}

export async function getSession(
  signal?: AbortSignal,
): Promise<Account | null> {
  const response = await request('me', { method: 'GET', signal });
  return response.status === 401 ? null : readAccount(response);
}

export async function signOut(): Promise<void> {
  const response = await request('sign-out', { method: 'POST' });
  if (response.status !== 204) throw new AuthError('unavailable');
}

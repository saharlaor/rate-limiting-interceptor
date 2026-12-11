// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';

const account = {
  id: 'account-id',
  email: 'person@example.test',
  role: 'user',
};
const testPassword = 'example password ';
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockRejectedValue(new Error('Unexpected request'));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function noSession() {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
}

async function enterCredentials(user: ReturnType<typeof userEvent.setup>) {
  await user.type(
    await screen.findByRole('textbox', { name: 'Email' }),
    account.email,
  );
  await user.type(screen.getByLabelText(/^Password\b/), testPassword);
}

it('shows the sign-in form when there is no session', async () => {
  noSession();
  render(<App />);

  expect(screen.getByRole('status').textContent).toBe('Checking your session…');
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Email' })).toBeTruthy();
  expect(screen.getByLabelText(/^Password\b/)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/auth/me',
    expect.objectContaining({ method: 'GET' }),
  );
});

it('submits the entered credentials and shows the signed-in account', async () => {
  noSession();
  fetchMock.mockResolvedValueOnce(Response.json(account));
  const user = userEvent.setup();
  render(<App />);

  await enterCredentials(user);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    '/api/auth/sign-in',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: account.email, password: testPassword }),
    }),
  );
  expect(
    await screen.findByRole('heading', { name: 'Signed in' }),
  ).toBeTruthy();
  expect(screen.getByText(account.email)).toBeTruthy();
  expect(screen.getByText('Role: user')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  expect(screen.queryByLabelText(/^Password\b/)).toBeNull();
});

it('shows an invalid credentials message and lets the user retry', async () => {
  noSession();
  fetchMock
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json(account));
  const user = userEvent.setup();
  render(<App />);

  await enterCredentials(user);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Email or password is incorrect.',
  );

  const password = screen.getByLabelText(/^Password\b/);
  await user.clear(password);
  await user.type(password, 'corrected password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));

  expect(fetchMock).toHaveBeenNthCalledWith(
    3,
    '/api/auth/sign-in',
    expect.objectContaining({
      body: JSON.stringify({
        email: account.email,
        password: 'corrected password',
      }),
    }),
  );
  expect(
    await screen.findByRole('heading', { name: 'Signed in' }),
  ).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('restores a session through /me on a fresh mount after sign-in', async () => {
  noSession();
  fetchMock.mockResolvedValueOnce(Response.json(account));
  const user = userEvent.setup();
  const firstMount = render(<App />);

  await enterCredentials(user);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Signed in' });
  firstMount.unmount();

  fetchMock.mockResolvedValueOnce(Response.json(account));
  render(<App />);

  expect(
    await screen.findByRole('heading', { name: 'Signed in' }),
  ).toBeTruthy();
  expect(screen.getByText(account.email)).toBeTruthy();
  expect(screen.queryByLabelText(/^Password\b/)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(fetchMock).toHaveBeenLastCalledWith(
    '/api/auth/me',
    expect.objectContaining({
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'error',
    }),
  );
});

it('returns to an empty sign-in form after sign-out is confirmed', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(account))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const user = userEvent.setup();
  render(<App />);

  await user.click(await screen.findByRole('button', { name: 'Sign out' }));

  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: 'Email' }).value,
  ).toBe('');
  expect(screen.getByLabelText<HTMLInputElement>(/^Password\b/).value).toBe('');
  expect(screen.queryByText(account.email)).toBeNull();
  expect(fetchMock).toHaveBeenLastCalledWith(
    '/api/auth/sign-out',
    expect.objectContaining({ method: 'POST' }),
  );
});

it('keeps sign-out available when the result is uncertain and exits on retry', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(account))
    .mockRejectedValueOnce(new TypeError('Connection lost'))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const user = userEvent.setup();
  render(<App />);

  await user.click(await screen.findByRole('button', { name: 'Sign out' }));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Unable to confirm sign-out. Try signing out again.',
  );
  expect(screen.getByRole('heading', { name: 'Signed in' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Sign out' }));

  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    '/api/auth/sign-out',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(fetchMock).toHaveBeenLastCalledWith(
    '/api/auth/sign-out',
    expect.objectContaining({ method: 'POST' }),
  );
});

it('keeps the test request action off the admin screen', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ ...account, role: 'admin' }));
  render(<App />);

  await screen.findByRole('heading', { name: 'Quota administration' });
  expect(
    screen.queryByRole('button', { name: 'Send test request' }),
  ).toBeNull();
});

it('sends one current-session GET per click and reports the limiter result', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(account))
    .mockResolvedValueOnce(
      Response.json({ userId: account.id }, { headers: { 'x-count': '0' } }),
    )
    .mockResolvedValueOnce(
      Response.json(
        { userId: account.id },
        { headers: { 'x-count': '0', 'x-rate-limit-status': 'paused' } },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        { retryAt: '2026-12-09T15:30:00.000Z', message: 'private detail' },
        { status: 429, headers: { 'Retry-After': '30' } },
      ),
    );
  const user = userEvent.setup();
  render(<App />);

  const button = await screen.findByRole('button', {
    name: 'Send test request',
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await user.click(button);
  expect(await screen.findByText('Requests remaining: 0.')).toBeTruthy();
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/limited', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'X-Expected-User-Id': account.id },
    signal: expect.any(AbortSignal),
  });

  await user.click(button);
  expect(await screen.findByText(/No usage was charged/)).toBeTruthy();
  expect(screen.queryByText('Requests remaining: 0.')).toBeNull();

  await user.click(button);
  expect(
    await screen.findByText(/Hourly request quota exhausted.*30 seconds/),
  ).toBeTruthy();
  expect(screen.queryByText(/private detail/)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it.each([200, 403])(
  'requires explicit session verification after a %i account mismatch and uncertain sign-out',
  async (status) => {
    fetchMock
      .mockResolvedValueOnce(Response.json(account))
      .mockResolvedValueOnce(
        Response.json(
          { userId: 'other' },
          { status, headers: { 'x-count': '99', 'Retry-After': '99' } },
        ),
      )
      .mockRejectedValueOnce(new TypeError('Connection lost'))
      .mockResolvedValueOnce(Response.json(account));
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole('button', { name: 'Send test request' }),
    );
    expect(await screen.findByText(/Refresh your session/)).toBeTruthy();
    expect(screen.queryByText(/99/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Unable to confirm sign-out. Try signing out again.',
    );
    const blocked = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Send test request',
    });
    expect(blocked.disabled).toBe(true);
    await user.click(blocked);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await user.click(screen.getByRole('button', { name: 'Refresh session' }));
    expect(
      (
        await screen.findByRole<HTMLButtonElement>('button', {
          name: 'Send test request',
        })
      ).disabled,
    ).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/auth/me',
      expect.anything(),
    );
  },
);

it('blocks another click while waiting and aborts when sign-out begins', async () => {
  let finishRequest!: (response: Response) => void;
  let finishSignOut!: (response: Response) => void;
  fetchMock
    .mockResolvedValueOnce(Response.json(account))
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishRequest = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishSignOut = resolve;
      }),
    );
  const user = userEvent.setup();
  render(<App />);

  const button = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Send test request',
  });
  await user.click(button);
  expect(button.disabled).toBe(true);
  await user.click(button);
  expect(fetchMock).toHaveBeenCalledTimes(2);

  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  finishRequest(
    Response.json({ userId: account.id }, { headers: { 'x-count': '98' } }),
  );
  finishSignOut(new Response(null, { status: 503 }));
  await screen.findByRole('alert');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Send test request' })
      .disabled,
  ).toBe(true);
  expect(screen.queryByText(/98/)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

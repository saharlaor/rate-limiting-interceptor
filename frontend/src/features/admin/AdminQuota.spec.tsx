// @vitest-environment jsdom

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';

const admin = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'admin@example.test',
  role: 'admin',
};
const account = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'user@example.test',
  role: 'user',
};
const fetchMock = vi.fn<typeof fetch>();
const windowEnd = '2099-12-08T12:00:00.000Z';

function page(
  used: number,
  end = windowEnd,
  sampledAt = Date.parse(end) - 60_000,
  bonus = 0,
) {
  return Response.json({
    accounts: [
      {
        ...account,
        used,
        bonus,
        remaining: 100 + bonus - used,
        effectiveQuota: 100 + bonus,
      },
    ],
    windowEnd: end,
    sampledAt,
    nextCursor: null,
  });
}

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockReset().mockRejectedValue(new Error('Unexpected request'));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('keeps the quota page out of the regular signed-in experience', async () => {
  fetchMock.mockResolvedValueOnce(Response.json(account));
  render(<App />);
  await screen.findByRole('heading', { name: 'Signed in' });
  expect(screen.queryByText('Account quotas')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('shows quota and confirms the target before resetting, then refreshes', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95));
  const user = userEvent.setup();
  render(<App />);
  expect(await screen.findByText('5 / 100 remaining')).toBeTruthy();
  expect(screen.getByText('95% used')).toBeTruthy();
  expect(screen.getByText('Warning')).toBeTruthy();
  expect(screen.getByText(/2099-12-08 12:00 UTC/)).toBeTruthy();

  await user.click(
    screen.getByRole('button', { name: 'Reset usage for ' + account.email }),
  );
  expect(
    await screen.findByText(/Clear charged usage for user@example.test/),
  ).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  fetchMock
    .mockImplementationOnce(async (_path, init) =>
      Response.json({
        ...JSON.parse(String(init?.body)),
        actorId: admin.id,
        targetId: account.id,
        action: 'reset_usage',
        outcome: 'applied',
      }),
    )
    .mockResolvedValueOnce(page(0));
  await user.click(
    await screen.findByRole('button', { name: 'Confirm reset' }),
  );
  expect(await screen.findByText(/Usage reset applied/)).toBeTruthy();
  expect(await screen.findByText('100 / 100 remaining')).toBeTruthy();
});

it('retains an unknown reset across reload and retries only the original intent', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(100))
    .mockRejectedValueOnce(new TypeError('Offline'));
  const user = userEvent.setup();
  const view = render(<App />);
  expect(await screen.findByText('Exceeded')).toBeTruthy();
  await user.click(
    screen.getByRole('button', { name: 'Reset usage for ' + account.email }),
  );
  await user.click(
    await screen.findByRole('button', { name: 'Confirm reset' }),
  );
  expect(await screen.findByText(/Reset outcome is unknown/)).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  const [path, init] = fetchMock.mock.calls[2];
  const intent = JSON.parse(String(init?.body));
  expect(intent).toEqual({ operationId: expect.any(String), windowEnd });

  view.unmount();
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(100));
  render(<App />);
  await screen.findByText('Exceeded');
  expect(
    screen.getByRole<HTMLButtonElement>('button', {
      name: 'Reset usage for ' + account.email,
    }).disabled,
  ).toBe(true);
  fetchMock.mockResolvedValueOnce(
    Response.json(
      {
        ...intent,
        actorId: admin.id,
        targetId: account.id,
        action: 'reset_usage',
        outcome: 'pending',
      },
      { status: 202 },
    ),
  );
  await user.click(screen.getByRole('button', { name: 'Retry same reset' }));
  expect(fetchMock).toHaveBeenLastCalledWith(
    path,
    expect.objectContaining({
      body: init?.body,
      headers: expect.objectContaining({ 'X-Expected-Admin-Id': admin.id }),
    }),
  );
  expect(await screen.findByText(/Reset is pending/)).toBeTruthy();

  fetchMock
    .mockResolvedValueOnce(
      Response.json({
        ...intent,
        actorId: admin.id,
        targetId: account.id,
        action: 'reset_usage',
        outcome: 'expired',
      }),
    )
    .mockResolvedValueOnce(page(0));
  await user.click(screen.getByRole('button', { name: 'Check status' }));
  expect(await screen.findByText(/Reset expired/)).toBeTruthy();
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/operations/' + intent.operationId,
      expect.objectContaining({ credentials: 'same-origin' }),
    ),
  );
});

it('offers to refresh after an unavailable snapshot and shows an empty page', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const user = userEvent.setup();
  render(<App />);
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Unable to load current quota',
  );
  fetchMock.mockResolvedValueOnce(
    Response.json({
      accounts: [],
      windowEnd,
      sampledAt: Date.parse(windowEnd) - 60_000,
      nextCursor: null,
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Refresh quotas' }));
  expect(await screen.findByText('No accounts on this page.')).toBeTruthy();
});

it('cancels an in-flight quota refresh on sign-out and starts fresh for the next admin', async () => {
  const nextAdmin = {
    ...admin,
    id: '00000000-0000-4000-8000-000000000003',
    email: 'next@example.test',
  };
  let refreshSignal: AbortSignal | null | undefined;
  let finishRefresh: ((response: Response) => void) | undefined;
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95))
    .mockImplementationOnce((_path, init) => {
      refreshSignal = init?.signal;
      return new Promise((resolve) => {
        finishRefresh = resolve;
      });
    })
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(nextAdmin))
    .mockResolvedValueOnce(page(20));
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText('5 / 100 remaining');

  await user.click(screen.getByRole('button', { name: 'Refresh quotas' }));
  expect(refreshSignal?.aborted).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await screen.findByRole('button', { name: 'Sign in' });
  expect(refreshSignal?.aborted).toBe(true);
  expect(screen.queryByText('5 / 100 remaining')).toBeNull();
  finishRefresh?.(page(99));

  await user.type(
    screen.getByRole('textbox', { name: 'Email' }),
    nextAdmin.email,
  );
  await user.type(screen.getByLabelText(/^Password\b/), 'example password');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByText('80 / 100 remaining');
  expect(screen.queryByText('1 / 100 remaining')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(6);
});

const storageKey = 'quota-reset:' + admin.id;
const savedIntent = {
  operationId: '00000000-0000-4000-8000-000000000004',
  targetId: account.id,
  windowEnd,
  email: account.email,
};
const mismatch = () =>
  Response.json({ code: 'ADMIN_ID_MISMATCH' }, { status: 403 });

it.each([
  '',
  JSON.stringify({ ...savedIntent, targetId: '../other' }),
  JSON.stringify({
    ...savedIntent,
    operationId: 'AAAAAAAA-0000-4000-8000-000000000004',
  }),
  JSON.stringify({ ...savedIntent, windowEnd: '2099-02-30T12:00:00.000Z' }),
  JSON.stringify({ ...savedIntent, email: '' }),
])('blocks reset recovery for a malformed saved record (%s)', async (raw) => {
  sessionStorage.setItem(storageKey, raw);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95));
  render(<App />);
  await screen.findByText(/Reset recovery storage is unavailable/);
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  expect(
    (
      await screen.findByRole<HTMLButtonElement>('button', {
        name: /Reset usage for/,
      })
    ).disabled,
  ).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
});

it.each(['Refresh quotas', 'Check status', 'Retry same reset'])(
  'hides quota and keeps recovery after an admin mismatch on %s',
  async (action) => {
    sessionStorage.setItem(storageKey, JSON.stringify(savedIntent));
    fetchMock
      .mockResolvedValueOnce(Response.json(admin))
      .mockResolvedValueOnce(page(95))
      .mockResolvedValueOnce(mismatch());
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('5 / 100 remaining');
    await user.click(screen.getByRole('button', { name: action }));
    await screen.findByText(/admin session changed/i);
    expect(screen.queryByText('5 / 100 remaining')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Retry same reset' }),
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sessionStorage.getItem(storageKey)).toBe(
      JSON.stringify(savedIntent),
    );
    fetchMock.mockResolvedValueOnce(Response.json(account));
    await user.click(screen.getByRole('button', { name: 'Refresh session' }));
    await screen.findByRole('heading', { name: 'Signed in' });
  },
);

it.each(['Check status', 'Retry same reset'])(
  'blocks %s as soon as 403 headers arrive with a stalled body',
  async (action) => {
    const raw = JSON.stringify(savedIntent, null, 2);
    sessionStorage.setItem(storageKey, raw);
    const cancel = vi.fn(() =>
      action === 'Check status'
        ? new Promise<void>(() => {})
        : Promise.reject(new Error('Body cleanup failed')),
    );
    const denied = new Response(new ReadableStream({ cancel }), {
      status: 403,
    });
    const readJson = vi.spyOn(denied, 'json');
    fetchMock
      .mockResolvedValueOnce(Response.json(admin))
      .mockResolvedValueOnce(page(95))
      .mockResolvedValueOnce(denied);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('5 / 100 remaining');
    await user.click(screen.getByRole('button', { name: action }));

    // The default find timeout is shorter than the admin request deadline.
    await screen.findByRole('button', { name: 'Refresh session' });
    expect(screen.getByRole('alert').textContent).toMatch(/admin session/i);
    expect(screen.queryByText('5 / 100 remaining')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Retry same reset' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Reset usage for/ }),
    ).toBeNull();
    expect(sessionStorage.getItem(storageKey)).toBe(raw);
    expect(readJson).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  },
);

it('hides delayed expired quota, bounds stale rechecks and recovers on manual refresh', async () => {
  const end = Date.parse(windowEnd);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return page(95, windowEnd, end - 10);
    })
    .mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return page(95, windowEnd, end - 1);
    });
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText(
    /Refresh quotas to check for the new window/,
    {},
    { timeout: 3500 },
  );
  expect(screen.queryByText('5 / 100 remaining')).toBeNull();
  expect(screen.queryByRole('button', { name: /Reset usage for/ })).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(5);
  fetchMock.mockResolvedValueOnce(page(0, '2099-12-08T13:00:00.000Z', end));
  await user.click(screen.getByRole('button', { name: 'Refresh quotas' }));
  await screen.findByText('100 / 100 remaining');
});

it('hides a previously displayed window and automatically picks up the new quota', async () => {
  const end = Date.parse(windowEnd);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95, windowEnd, end - 250))
    .mockResolvedValueOnce(page(95))
    .mockResolvedValueOnce(page(0, '2099-12-08T13:00:00.000Z', end));
  render(<App />);
  await screen.findByText('5 / 100 remaining');
  await screen.findByText(/Waiting for the new quota window/);
  expect(screen.queryByRole('button', { name: /Reset usage for/ })).toBeNull();
  await screen.findByText('100 / 100 remaining', {}, { timeout: 2500 });
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it.each(['Check status', 'Retry same reset'])(
  'cancels %s on sign-out and ignores a late result',
  async (action) => {
    const raw = JSON.stringify(savedIntent);
    sessionStorage.setItem(storageKey, raw);
    let signal: AbortSignal | null | undefined;
    let finishSignOut!: (response: Response) => void;
    let finish!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(Response.json(admin))
      .mockResolvedValueOnce(page(95))
      .mockImplementationOnce((_path, init) => {
        signal = init?.signal;
        return new Promise((resolve) => {
          finish = resolve;
        });
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSignOut = resolve;
          }),
      );
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('5 / 100 remaining');
    await user.click(screen.getByRole('button', { name: action }));
    expect(signal?.aborted).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signal?.aborted).toBe(true);
    finish(
      Response.json({
        ...savedIntent,
        actorId: admin.id,
        action: 'reset_usage',
        outcome: 'applied',
      }),
    );
    finishSignOut(new Response(null, { status: 204 }));
    await screen.findByRole('button', { name: 'Sign in' });
    expect(sessionStorage.getItem(storageKey)).toBe(raw);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  },
);

it.each(['Check status', 'Retry same reset'])(
  'releases %s after the deadline and leaves a missing operation unresolved',
  { timeout: 12_000 },
  async (action) => {
    const raw = JSON.stringify(savedIntent);
    sessionStorage.setItem(storageKey, raw);
    let signal: AbortSignal | null | undefined;
    fetchMock
      .mockResolvedValueOnce(Response.json(admin))
      .mockResolvedValueOnce(page(95))
      .mockImplementationOnce((_path, init) => {
        signal = init?.signal;
        return new Promise(() => {});
      })
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('5 / 100 remaining');
    await user.click(screen.getByRole('button', { name: action }));
    expect(signal?.aborted).toBe(false);
    await screen.findByText(/Reset outcome is unknown/, {}, { timeout: 7000 });
    expect(signal?.aborted).toBe(true);
    expect(sessionStorage.getItem(storageKey)).toBe(raw);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await user.click(screen.getByRole('button', { name: 'Check status' }));
    await screen.findByText(/No operation record is visible yet/);
    expect(sessionStorage.getItem(storageKey)).toBe(raw);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  },
);

it('keeps a saved record when a status response belongs to another intent', async () => {
  const raw = JSON.stringify(savedIntent);
  sessionStorage.setItem(storageKey, raw);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95))
    .mockResolvedValueOnce(
      Response.json({
        ...savedIntent,
        targetId: admin.id,
        actorId: admin.id,
        action: 'reset_usage',
        outcome: 'applied',
      }),
    );
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText('5 / 100 remaining');
  await user.click(screen.getByRole('button', { name: 'Check status' }));
  await screen.findByText(/Reset outcome is unknown/);
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('shows active extras, validates the grant, and retries the exact saved amount after reload', async () => {
  const bonusPage = () => page(95, windowEnd, undefined, 25);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(bonusPage())
    .mockRejectedValueOnce(new TypeError('Offline'));
  const user = userEvent.setup();
  const view = render(<App />);
  expect(await screen.findByText('30 / 125 remaining')).toBeTruthy();
  expect(screen.getByText('25 extra requests')).toBeTruthy();
  expect(screen.getByText('76% used')).toBeTruthy();
  await user.click(
    screen.getByRole('button', {
      name: 'Add extra requests for ' + account.email,
    }),
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Add extra requests',
  });
  expect(
    within(dialog).getByRole('button', { name: 'Close confirmation' }),
  ).toBeTruthy();
  expect(dialog.textContent).toContain(account.email);
  expect(dialog.textContent).toContain('2099-12-08 11:00 UTC');
  expect(dialog.textContent).toContain('2099-12-08 12:00 UTC');
  const input = screen.getByRole('textbox', { name: 'Extra requests' });
  const confirm = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Confirm extra requests',
  });
  for (const invalid of ['0', '1.5', '1000001']) {
    await user.clear(input);
    await user.type(input, invalid);
    expect(confirm.disabled).toBe(true);
  }
  await user.clear(input);
  await user.type(input, '10');
  await user.click(confirm);
  await screen.findByText(/Grant outcome is unknown/);
  const [path, init] = fetchMock.mock.calls[2];
  expect(path).toBe(
    '/api/admin/accounts/' + account.id + '/add-extra-requests',
  );
  expect(JSON.parse(String(init?.body))).toEqual({
    operationId: expect.any(String),
    windowEnd,
    amount: 10,
  });
  expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toMatchObject({
    action: 'add_extra_requests',
    targetId: account.id,
    amount: 10,
  });

  view.unmount();
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(0, '2099-12-08T13:00:00.000Z'))
    .mockImplementationOnce(async () =>
      Response.json(
        {
          ...JSON.parse(String(init?.body)),
          actorId: admin.id,
          targetId: account.id,
          action: 'add_extra_requests',
          outcome: 'cap_exceeded',
        },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(page(0, '2099-12-08T13:00:00.000Z'));
  render(<App />);
  await screen.findByText('100 / 100 remaining');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: /Reset usage for/ })
      .disabled,
  ).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Retry same grant' }));
  await screen.findByText(/window bonus cap/);
  expect(fetchMock.mock.calls[5]).toEqual([
    path,
    expect.objectContaining({
      body: init?.body,
      headers: expect.objectContaining({ 'X-Expected-Admin-Id': admin.id }),
    }),
  ]);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});

it('keeps a saved grant on a mismatched receipt or a denial and blocks new changes for the next admin', async () => {
  const raw = JSON.stringify({
    ...savedIntent,
    action: 'add_extra_requests',
    amount: 20,
  });
  sessionStorage.setItem(storageKey, raw);
  const nextAdmin = { ...admin, id: '00000000-0000-4000-8000-000000000005' };
  const denied = new Response(
    new ReadableStream({ cancel: () => new Promise<void>(() => {}) }),
    { status: 403 },
  );
  const readJson = vi.spyOn(denied, 'json');
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95))
    .mockResolvedValueOnce(
      Response.json({
        ...JSON.parse(raw),
        actorId: admin.id,
        outcome: 'applied',
        amount: 21,
      }),
    )
    .mockResolvedValueOnce(denied)
    .mockResolvedValueOnce(Response.json(nextAdmin))
    .mockResolvedValueOnce(page(95));
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText('5 / 100 remaining');
  await user.click(screen.getByRole('button', { name: 'Check status' }));
  await waitFor(() =>
    expect(screen.getByText(/Grant outcome is unknown/)).toBeTruthy(),
  );
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
  await user.click(screen.getByRole('button', { name: 'Retry same grant' }));
  await user.click(
    await screen.findByRole('button', { name: 'Refresh session' }),
  );
  await screen.findByText(/Another admin has a saved operation/);
  expect(readJson).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Retry same grant' })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>('button', {
      name: /Add extra requests for/,
    }).disabled,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: /Reset usage for/ })
      .disabled,
  ).toBe(true);
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
});

it('retains a grant record with a malformed amount without sending an operation request', async () => {
  const raw = JSON.stringify({
    ...savedIntent,
    action: 'add_extra_requests',
    amount: '20',
  });
  sessionStorage.setItem(storageKey, raw);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95));
  render(<App />);
  await screen.findByText(/recovery storage is unavailable/);
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
});

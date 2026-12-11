// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';

const sockets = vi.hoisted(() => ({
  create: vi.fn(),
}));
vi.mock('./quota-live-socket', () => ({ openQuotaSocket: sockets.create }));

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
const version = '0000000000000000000';
const windowEnd = '2099-12-08T12:00:00.000Z';

function page(
  used: number,
  end = windowEnd,
  sampledAt = Date.parse(end) - 60_000,
  bonus = 0,
  pausedUntil: string | null = null,
) {
  return Response.json({
    accounts: [
      {
        ...account,
        used,
        bonus,
        baseLimit: 100,
        baseVersion: version,
        pauseVersion: version,
        paused: pausedUntil !== null,
        pausedUntil,
        remaining: 100 + bonus - used,
        effectiveQuota: 100 + bonus,
        status: pausedUntil
          ? 'Paused'
          : used >= 100 + bonus
            ? 'Exceeded'
            : used * 10 >= (100 + bonus) * 9
              ? 'Warning'
              : 'OK',
        lastRequestAt: null,
      },
    ],
    windowEnd: end,
    sampledAt,
    nextBoundary: pausedUntil
      ? Math.min(Date.parse(end), Date.parse(pausedUntil))
      : Date.parse(end),
    nextCursor: null,
  });
}

beforeEach(() => {
  sockets.create.mockReset().mockImplementation(() => ({
    on: vi.fn(),
    once: vi.fn(),
    removeAllListeners: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    io: { on: vi.fn(), off: vi.fn() },
  }));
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
  expect(
    within(screen.getByRole('row', { name: account.email })).getByText(
      'Warning',
    ),
  ).toBeTruthy();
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
  expect(
    await screen.findByText('Exceeded', { selector: 'span' }),
  ).toBeTruthy();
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
  await screen.findByText('Exceeded', { selector: 'span' });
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
      nextBoundary: Date.parse(windowEnd),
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
  JSON.stringify({ ...savedIntent, targetId: '../other' }),
  JSON.stringify({ ...savedIntent, windowEnd: '2099-02-30T12:00:00.000Z' }),
])('blocks reset recovery for a malformed saved record (%s)', async (raw) => {
  sessionStorage.setItem(storageKey, raw);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95));
  render(<App />);
  await screen.findByText(/Operation recovery storage is unavailable/);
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

it('hides quota and keeps recovery after an admin mismatch on refresh', async () => {
  sessionStorage.setItem(storageKey, JSON.stringify(savedIntent));
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95))
    .mockResolvedValueOnce(mismatch());
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText('5 / 100 remaining');
  await user.click(screen.getByRole('button', { name: 'Refresh quotas' }));
  await screen.findByText(/admin session changed/i);
  expect(screen.queryByText('5 / 100 remaining')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry same reset' })).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(sessionStorage.getItem(storageKey)).toBe(JSON.stringify(savedIntent));
  fetchMock.mockResolvedValueOnce(Response.json(account));
  await user.click(screen.getByRole('button', { name: 'Refresh session' }));
  await screen.findByRole('heading', { name: 'Signed in' });
});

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

it(
  'releases Retry same reset after the deadline and leaves a missing operation unresolved',
  { timeout: 12_000 },
  async () => {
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
    await user.click(screen.getByRole('button', { name: 'Retry same reset' }));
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

it('recovers an ambiguous timed pause by status after reload and refreshes at its cross-hour expiry', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(100))
    .mockRejectedValueOnce(new TypeError('Offline'))
    .mockResolvedValueOnce(page(100));
  const user = userEvent.setup();
  const view = render(<App />);
  await user.click(
    await screen.findByRole('button', {
      name: 'Pause throttling for ' + account.email,
    }),
  );
  const dialog = await screen.findByRole('dialog', {
    name: 'Pause throttling',
  });
  expect(dialog.textContent).toContain(account.email);
  await user.click(
    within(dialog).getByRole('button', { name: 'Confirm pause throttling' }),
  );
  await screen.findByText(/Quota policy outcome is unknown/);
  const body = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
  expect(body).toEqual({
    operationId: expect.any(String),
    expectedVersion: version,
    pause: {
      mode: 'duration',
      minutes: 15,
      sampledAt: Date.parse(windowEnd) - 60_000,
    },
  });
  expect(fetchMock.mock.calls[2][0]).toBe(
    '/api/admin/accounts/' + account.id + '/pause-throttling',
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  view.unmount();

  const nextWindow = '2099-12-08T13:00:00.000Z';
  const expiry = '2099-12-08T12:14:00.000Z';
  const confirmed = {
    ...body,
    actorId: admin.id,
    targetId: account.id,
    action: 'pause_throttling',
    outcome: 'applied',
    pausedUntil: expiry,
  };
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(100, nextWindow))
    .mockResolvedValueOnce(
      Response.json({ ...confirmed, pause: { mode: 'until', until: expiry } }),
    )
    .mockResolvedValueOnce(page(100, nextWindow))
    .mockResolvedValueOnce(Response.json(confirmed))
    .mockResolvedValueOnce(
      page(100, nextWindow, Date.parse(expiry) - 500, 0, expiry),
    )
    .mockResolvedValueOnce(page(100, nextWindow, Date.parse(expiry)));
  render(<App />);
  await screen.findByText('Exceeded', { selector: 'span' });
  expect(fetchMock).toHaveBeenCalledTimes(6);
  await user.click(screen.getByRole('button', { name: 'Check status' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(8));
  expect(sessionStorage.getItem(storageKey)).not.toBeNull();
  await user.click(screen.getByRole('button', { name: 'Check status' }));
  await screen.findByText('Paused', { selector: 'span' });
  expect(screen.getByText('0 / 100 remaining')).toBeTruthy();
  expect(screen.getByText('100% used')).toBeTruthy();
  expect(screen.getByText('Paused until 2099-12-08 12:14:00 UTC')).toBeTruthy();
  expect(
    screen.getByRole('button', {
      name: 'Resume throttling for ' + account.email,
    }),
  ).toBeTruthy();
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  expect(fetchMock.mock.calls[8]).toEqual([
    '/api/admin/operations/' + body.operationId,
    expect.objectContaining({ headers: { 'X-Expected-Admin-Id': admin.id } }),
  ]);
  await screen.findByText('Exceeded', { selector: 'span' }, { timeout: 2000 });
  expect(fetchMock).toHaveBeenCalledTimes(11);
});

it('closes an unreceived policy with the exact saved intent after a lost close response', async () => {
  const {
    email: _email,
    targetId: _targetId,
    ...body
  } = {
    email: account.email,
    targetId: account.id,
    operationId: '62dbcb2b-b1ac-450f-8db4-5cf9f2121cf2',
    action: 'set_base_limit',
    expectedVersion: version,
    baseLimit: 55,
  };
  const raw = JSON.stringify({
    ...body,
    email: account.email,
    targetId: account.id,
  });
  sessionStorage.setItem(storageKey, raw);
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(5))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(page(6))
    .mockRejectedValueOnce(new Error('close response lost'))
    .mockResolvedValueOnce(page(7))
    .mockResolvedValueOnce(
      Response.json({
        ...body,
        actorId: admin.id,
        targetId: account.id,
        outcome: 'closed',
      }),
    )
    .mockResolvedValueOnce(page(8));
  render(<App />);
  const user = userEvent.setup();
  const status = await screen.findByRole('button', { name: 'Check status' });
  await user.click(status);
  await screen.findByText('94 / 100 remaining');
  expect(sessionStorage.getItem(storageKey)).toBe(raw);

  await user.click(
    screen.getByRole('button', { name: 'Close if not received' }),
  );
  await screen.findByText('93 / 100 remaining');
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
  expect(fetchMock.mock.calls[4][0]).toBe(
    '/api/admin/accounts/' + account.id + '/close-policy',
  );
  expect(JSON.parse(String(fetchMock.mock.calls[4][1]?.body))).toEqual(body);

  await user.click(status);
  await screen.findByText(/closed before it was received/);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(1);
});

it('keeps a focused grant dialog open across pause expiry in the same window', async () => {
  const expiry = Date.parse(windowEnd) - 5000;
  let finishRefresh!: (response: Response) => void;
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(
      page(5, windowEnd, expiry - 700, 0, new Date(expiry).toISOString()),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
    );
  render(<App />);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', {
      name: 'Add extra requests for ' + account.email,
    }),
  );
  const dialog = await screen.findByRole('dialog');
  const input = within(dialog).getByRole('textbox', { name: 'Extra requests' });
  const confirm = within(dialog).getByRole<HTMLButtonElement>('button', {
    name: 'Confirm extra requests',
  });
  await user.type(input, '12');
  expect(confirm.getAttribute('aria-disabled')).toBe('false');
  await waitFor(() =>
    expect(confirm.getAttribute('aria-disabled')).toBe('true'),
  );
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(document.activeElement).toBe(input);
  await waitFor(() => expect(finishRefresh).toBeDefined());
  finishRefresh(page(6, windowEnd, expiry));
  await waitFor(() =>
    expect(confirm.getAttribute('aria-disabled')).toBe('false'),
  );
  expect((input as HTMLInputElement).value).toBe('12');
  expect(document.activeElement).toBe(input);
});

it('refreshes a snapshot on reconnect without retrying a saved policy', async () => {
  let finishEarlier!: (response: Response) => void;
  let finishReconnect!: (response: Response) => void;
  sessionStorage.setItem(
    storageKey,
    JSON.stringify({
      email: account.email,
      targetId: account.id,
      operationId: '62dbcb2b-b1ac-450f-8db4-5cf9f2121cf2',
      action: 'resume_throttling',
      expectedVersion: version,
    }),
  );
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(5))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishEarlier = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishReconnect = resolve;
        }),
    );
  render(<App />);
  await screen.findByText('95 / 100 remaining');
  await userEvent.click(screen.getByRole('button', { name: 'Refresh quotas' }));
  await waitFor(() => expect(finishEarlier).toBeDefined());
  act(() => window.dispatchEvent(new Event('offline')));
  expect(screen.queryByText(account.email)).toBeNull();
  act(() => window.dispatchEvent(new Event('online')));
  await waitFor(() => expect(finishReconnect).toBeDefined());
  await act(async () => finishEarlier(page(7)));
  expect(screen.queryByText(account.email)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  await act(async () => finishReconnect(page(6)));
  await screen.findByText('94 / 100 remaining');
  expect(screen.getByRole('button', { name: 'Check status' })).toBeTruthy();
  expect(
    fetchMock.mock.calls.every(([, init]) => init?.method !== 'POST'),
  ).toBe(true);
});

it('hides expanded activity and analytics offline and verifies the session before requesting them again', async () => {
  const sampledAt = Date.parse(windowEnd) - 60_000;
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95))
    .mockResolvedValueOnce(
      Response.json({
        totalRegistered: 3,
        nearLimit: { percent: 100, warning: 1, unpaused: 1 },
        rejectedTodayUtc: 1,
        topUsers: [{ id: account.id, requests: 5 }],
        windowEnd,
        sampledAt,
        nextBoundary: Date.parse(windowEnd),
      }),
    )
    .mockImplementationOnce(
      (_path, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    )
    .mockResolvedValueOnce(mismatch());

  const user = userEvent.setup();
  render(<App />);
  await user.click(
    await screen.findByRole('button', { name: 'Show analytics' }),
  );
  await screen.findByText('429s today (UTC)');
  await user.click(
    screen.getByRole('button', { name: 'View activity for ' + account.email }),
  );
  await screen.findByText('Loading Account activity…');
  const request = fetchMock.mock.calls[3][1];
  expect(new Headers(request?.headers).get('X-Expected-Admin-Id')).toBe(
    admin.id,
  );

  act(() => window.dispatchEvent(new Event('offline')));
  expect(screen.queryByText('429s today (UTC)')).toBeNull();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(request?.signal?.aborted).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(4);

  act(() => window.dispatchEvent(new Event('online')));
  await screen.findByText(/admin session changed/i);
  expect(fetchMock.mock.calls[4][0]).toBe('/api/admin/accounts');
  expect(fetchMock).toHaveBeenCalledTimes(5);
  expect(screen.queryByText('429s today (UTC)')).toBeNull();
});

it('rechecks an initial analytics 503, an expired first snapshot and a rollover 503 with backoff', async () => {
  const analytics = (sampledAt: number) =>
    Response.json({
      totalRegistered: 3,
      nearLimit: null,
      rejectedTodayUtc: 0,
      topUsers: [],
      windowEnd,
      sampledAt,
      nextBoundary: Date.parse(windowEnd),
    });
  let finishFirst!: (response: Response) => void;
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(page(95))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(analytics(Date.parse(windowEnd) - 60_000));

  render(<App />);
  const show = await screen.findByRole('button', { name: 'Show analytics' });
  vi.useFakeTimers();
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  fireEvent.click(show);
  await advance(10);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  await advance(200);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  await advance(50);
  await advance(10);
  expect(fetchMock).toHaveBeenCalledTimes(4);
  finishFirst(analytics(Date.parse(windowEnd) - 1));
  await advance(10);
  expect(screen.queryByText('429s today (UTC)')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(4);
  await advance(400);
  expect(fetchMock).toHaveBeenCalledTimes(4);
  await advance(100);
  await advance(10);
  expect(fetchMock).toHaveBeenCalledTimes(5);
  expect(screen.queryByText('429s today (UTC)')).toBeNull();
  await advance(900);
  expect(fetchMock).toHaveBeenCalledTimes(5);
  await advance(100);
  await advance(10);
  expect(fetchMock).toHaveBeenCalledTimes(6);
  expect(screen.getByText('429s today (UTC)')).toBeTruthy();
});

it('keeps pagination focus through loading, a sparse page and an error, and clears the cursor on filter change', async () => {
  const emptyPage = (
    nextCursor: string | null,
    nextBoundary = Date.parse(windowEnd),
  ) =>
    Response.json({
      accounts: [],
      windowEnd,
      sampledAt: Date.parse(windowEnd) - 60_000,
      nextBoundary,
      nextCursor,
    });
  let finishNext!: (response: Response) => void;
  fetchMock
    .mockResolvedValueOnce(Response.json(admin))
    .mockResolvedValueOnce(emptyPage(account.id))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNext = resolve;
        }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(emptyPage(null, Date.parse(windowEnd) - 59_900))
    .mockResolvedValueOnce(page(20));
  const user = userEvent.setup();
  render(<App />);
  const next = await screen.findByRole('button', { name: 'Next page' });
  await screen.findByText(/More accounts remain/);
  const pagination = screen.getByRole('group', { name: 'Account pagination' });
  next.focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByText('Loading account quotas…')).toBeTruthy();
  expect(document.activeElement).toBe(pagination);

  finishNext(emptyPage(admin.id));
  await screen.findByText(/More accounts remain/);
  expect(document.activeElement).toBe(pagination);
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Previous page' }),
  );
  await user.tab();
  expect(document.activeElement).toBe(next);
  await user.keyboard('{Enter}');
  await screen.findByText(/Unable to load current quota/);
  expect(document.activeElement).toBe(pagination);
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Previous page' }),
  );
  const status = screen.getByLabelText('Quota status');
  status.focus();
  vi.useFakeTimers();
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  fireEvent.change(status, { target: { value: 'OK' } });
  await advance(10);
  expect(screen.getByText('No accounts on this page.')).toBeTruthy();
  expect(fetchMock.mock.lastCall?.[0]).toBe('/api/admin/accounts?status=OK');

  await advance(100);
  expect(screen.queryByText('No accounts on this page.')).toBeNull();
  await advance(250);
  await advance(10);
  expect(screen.getByText('80 / 100 remaining')).toBeTruthy();
  expect(fetchMock.mock.lastCall?.[0]).toBe('/api/admin/accounts?status=OK');
  expect(document.activeElement).toBe(status);
});

it('refreshes the account table on connect and shows only the selected live stream', async () => {
  let used = 95;
  let deferred: Promise<Response> | undefined;
  fetchMock.mockImplementation(async (input) => {
    const path = String(input);
    if (path === '/api/auth/me') return Response.json(admin);
    if (path === '/api/admin/accounts') return deferred ?? page(used);
    return new Response(null, { status: 503 });
  });
  render(<App />);
  await screen.findByText('5 / 100 remaining');
  expect(screen.getByRole('table', { name: 'Account quotas' })).toBeTruthy();
  function event(name: string, payload?: unknown) {
    const socket = sockets.create.mock.results.at(-1)!.value;
    const listener = socket.on.mock.calls.find(
      ([key]: [string]) => key === name,
    )[1];
    act(() => listener(payload));
  }
  await waitFor(() =>
    expect(sockets.create).toHaveBeenCalledWith(admin.id, undefined),
  );
  used = 96;
  event('connect');
  await screen.findByText('4 / 100 remaining');
  fireEvent.click(
    screen.getByRole('button', { name: 'View activity for ' + account.email }),
  );
  await waitFor(() =>
    expect(sockets.create).toHaveBeenLastCalledWith(admin.id, account.id),
  );
  const previous = sockets.create.mock.results[0].value;
  const oldDisconnect = previous.on.mock.calls.find(
    ([key]: [string]) => key === 'disconnect',
  )[1];
  act(() => oldDisconnect('io client disconnect'));
  expect(screen.getByRole('table', { name: 'Account quotas' })).toBeTruthy();
  event('connect');
  event('rate:update', { outcome: 'admitted', occurredAt: windowEnd });
  expect(await screen.findByText(/Admitted/)).toBeTruthy();
  let finishStale!: (response: Response) => void;
  deferred = new Promise((resolve) => (finishStale = resolve));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh quotas' }));
  const staleSignal = fetchMock.mock.lastCall?.[1]?.signal;
  let finishFresh!: (response: Response) => void;
  deferred = new Promise((resolve) => (finishFresh = resolve));
  event('disconnect', 'transport close');
  expect(staleSignal?.aborted).toBe(true);
  expect(screen.queryByRole('table', { name: 'Account quotas' })).toBeNull();
  expect(screen.queryByText(/Admitted/)).toBeNull();
  await act(async () => finishStale(page(99)));
  expect(screen.queryByText('1 / 100 remaining')).toBeNull();
  // REST restores the dashboard while the transport is still down.
  await act(async () => finishFresh(page(97)));
  await screen.findByText('3 / 100 remaining');
  expect(screen.getByText(/gap in live events/i)).toBeTruthy();
  expect(screen.queryAllByText('Live')).toHaveLength(0);
  expect(sockets.create).toHaveBeenCalledTimes(2);
  // A second gap followed by an early reconnect also waits for REST.
  event('connect');
  let finishReconnect!: (response: Response) => void;
  deferred = new Promise((resolve) => (finishReconnect = resolve));
  event('disconnect', 'transport close');
  event('connect');
  expect(screen.queryAllByText('Live')).toHaveLength(0);
  await act(async () => finishReconnect(page(98)));
  await screen.findByText('2 / 100 remaining');
  event('disconnect', 'io server disconnect');
  expect(screen.getByText(/admin session changed/i)).toBeTruthy();
  expect(screen.queryByRole('table', { name: 'Account quotas' })).toBeNull();
  expect(screen.queryByText(/Admitted/)).toBeNull();
});

it('preserves a pending reset across a live drop until explicit recovery', async () => {
  let finishReset!: (response: Response) => void;
  const reset = new Promise<Response>((resolve) => (finishReset = resolve));
  let finishStatus!: (response: Response) => void;
  const status = new Promise<Response>((resolve) => (finishStatus = resolve));
  let used = 95;
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === '/api/auth/me') return Response.json(admin);
    expect(new Headers(init?.headers).get('X-Expected-Admin-Id')).toBe(
      admin.id,
    );
    if (path === '/api/admin/accounts') return page(used);
    if (init?.method === 'POST') return reset;
    if (path.startsWith('/api/admin/operations/')) return status;
    throw new Error('Unexpected request');
  });
  const storageKey = 'quota-reset:' + admin.id;
  render(<App />);
  await screen.findByText('5 / 100 remaining');
  await waitFor(() => expect(sockets.create).toHaveBeenCalled());
  const socket = sockets.create.mock.results[0].value;
  function event(name: string, payload?: string) {
    const listener = socket.on.mock.calls.find(
      ([key]: [string]) => key === name,
    )[1];
    act(() => listener(payload));
  }
  event('connect');
  fireEvent.click(
    screen.getByRole('button', { name: 'Reset usage for ' + account.email }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm reset' }));
  const submissions = () =>
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  await waitFor(() => expect(submissions()).toHaveLength(1));
  const raw = sessionStorage.getItem(storageKey);
  expect(raw).toBeTruthy();
  const response = () =>
    Response.json({
      ...JSON.parse(raw!),
      actorId: admin.id,
      outcome: 'applied',
    });

  used = 97;
  event('disconnect', 'transport close');
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  await screen.findByText('3 / 100 remaining');
  const check = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Check status',
  });
  expect(check.disabled).toBe(false);
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
  expect(submissions()).toHaveLength(1);

  fireEvent.click(check);
  const statusPath = '/api/admin/operations/' + JSON.parse(raw!).operationId;
  expect(
    fetchMock.mock.calls.filter(([path]) => path === statusPath),
  ).toHaveLength(1);
  await act(async () => finishReset(response()));
  expect(check.disabled).toBe(true);
  expect(sessionStorage.getItem(storageKey)).toBe(raw);
  expect(screen.queryByText(/Usage reset applied/)).toBeNull();
  expect(submissions()).toHaveLength(1);

  await act(async () => finishStatus(response()));
  await screen.findByText(/Usage reset applied/);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  expect(submissions()).toHaveLength(1);
});

it('keeps row actions keyboard reachable and checks a changed policy before submitting', async () => {
  let finish!: (response: Response) => void;
  const refreshing = new Promise<Response>((resolve) => (finish = resolve));
  let reads = 0;
  fetchMock.mockImplementation(async (input) => {
    if (String(input) === '/api/auth/me') return Response.json(admin);
    if (String(input) === '/api/admin/accounts')
      return ++reads === 1 ? page(95) : refreshing;
    throw new Error('Unexpected request');
  });
  const user = userEvent.setup();
  render(<App />);
  const extra = await screen.findByRole('button', {
    name: 'Add extra requests for ' + account.email,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh quotas' }));
  extra.focus();
  await user.tab();
  const adjust = screen.getByRole('button', {
    name: 'Adjust limit for ' + account.email,
  });
  expect(document.activeElement).toBe(adjust);
  await user.keyboard('{Enter}');
  const confirm = await screen.findByRole('button', {
    name: 'Confirm adjust limit',
  });
  confirm.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByText(/quota is refreshing/i)).toBeTruthy();
  expect(document.activeElement).toBe(confirm);
  const updated = await page(95).json();
  updated.accounts[0].baseVersion = '0000000000000000001';
  await act(async () => finish(Response.json(updated)));
  await user.keyboard('{Enter}');
  expect(screen.getByText(/quota snapshot changed/i)).toBeTruthy();
  expect(document.activeElement).toBe(confirm);
  expect(sessionStorage.length).toBe(0);
  expect(reads).toBe(2);
});

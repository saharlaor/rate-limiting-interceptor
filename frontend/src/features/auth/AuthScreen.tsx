import { Alert, Button, Stack, Text, TextInput, Title } from '@mantine/core';
import type { ButtonProps } from '@mantine/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AdminQuota } from '../admin/AdminQuota';
import { AuthError, getSession, signIn, signOut } from './auth-api';
import type { Account } from './auth-api';
import styles from './AuthScreen.module.scss';

const buttonVars: ButtonProps['vars'] = () => ({
  root: {
    '--button-bg': 'var(--auth-button-bg)',
    '--button-hover': 'var(--auth-button-hover)',
    '--button-color': 'var(--auth-button-text)',
  },
});

type Session =
  | { status: 'checking' | 'unavailable' | 'signed-out' }
  | { status: 'signed-in'; account: Account };

function signInMessage(error: unknown): string {
  if (error instanceof AuthError) {
    if (error.kind === 'invalid-credentials')
      return 'Email or password is incorrect.';
    if (error.kind === 'invalid-input')
      return 'Check your email and password and try again.';
  }
  return 'Unable to sign in right now. Try again.';
}

const unknownResult =
  'The request outcome is unknown. Sending another request may use quota.';

function readNonnegativeInteger(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

async function readTestResult(response: Response, accountId: string) {
  if (response.status === 401 || response.status === 403) {
    return {
      message: 'Your session may have expired. Refresh your session.',
      refresh: true,
    };
  }
  if (response.status === 429) {
    const seconds = readNonnegativeInteger(response.headers.get('Retry-After'));
    return {
      message:
        seconds === undefined
          ? 'Hourly request quota exhausted. Retry time is unavailable.'
          : `Hourly request quota exhausted. The server advised waiting ${seconds} ${seconds === 1 ? 'second' : 'seconds'} before retrying.`,
    };
  }
  if (response.status === 503) {
    return { message: 'Request quota is temporarily unavailable.' };
  }
  if (response.status !== 200) return { message: unknownResult };

  const body: unknown = await response.json().catch(() => null);
  if (
    !body ||
    typeof body !== 'object' ||
    !('userId' in body) ||
    body.userId !== accountId
  ) {
    return {
      message:
        'Unable to verify the account for this request. Refresh your session.',
      refresh: true,
    };
  }

  const status = response.headers.get('x-rate-limit-status');
  if (status === 'paused') {
    return { message: 'Rate limiting is paused. No usage was charged.' };
  }
  const remaining = readNonnegativeInteger(response.headers.get('x-count'));
  return {
    message:
      status === null && remaining !== undefined
        ? `Requests remaining: ${remaining}.`
        : 'Request succeeded. Remaining quota is unavailable.',
  };
}

function TestRequest({
  accountId,
  needsRefresh,
  onRequireRefresh,
  onRefreshSession,
}: {
  accountId: string;
  needsRefresh: boolean;
  onRequireRefresh: () => void;
  onRefreshSession: () => void;
}) {
  const [waiting, setWaiting] = useState(false);
  const [result, setResult] =
    useState<Awaited<ReturnType<typeof readTestResult>>>();
  const pending = useRef<AbortController | null>(null);

  useLayoutEffect(() => () => pending.current?.abort(), []);

  async function send() {
    if (pending.current || needsRefresh) return;

    const controller = new AbortController();
    pending.current = controller;
    setWaiting(true);
    setResult(undefined);
    const deadline = setTimeout(() => {
      controller.abort();
      setResult({ message: `The request timed out. ${unknownResult}` });
      pending.current = null;
      setWaiting(false);
    }, 10_000);
    controller.signal.addEventListener('abort', () => clearTimeout(deadline), {
      once: true,
    });
    try {
      const response = await fetch('/api/limited', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'X-Expected-User-Id': accountId },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const nextResult = await readTestResult(response, accountId);
      if (!controller.signal.aborted) {
        if (nextResult.refresh) onRequireRefresh();
        setResult(nextResult);
      }
    } catch {
      if (!controller.signal.aborted) setResult({ message: unknownResult });
    } finally {
      clearTimeout(deadline);
      if (!controller.signal.aborted) {
        pending.current = null;
        setWaiting(false);
      }
    }
  }

  return (
    <Stack gap="xs">
      <Button
        className={styles.button}
        vars={buttonVars}
        loading={waiting}
        disabled={needsRefresh}
        onClick={send}
      >
        Send test request
      </Button>
      <Text component="output" size="sm">
        {waiting ? 'Sending test request…' : result?.message}
      </Text>
      {needsRefresh && (
        <Button
          className={styles.button}
          vars={buttonVars}
          onClick={onRefreshSession}
        >
          Refresh session
        </Button>
      )}
    </Stack>
  );
}

export function AuthScreen() {
  const [session, setSession] = useState<Session>({ status: 'checking' });
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [testRequestNeedsRefresh, setTestRequestNeedsRefresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingWrite = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getSession(controller.signal).then(
      (account) => {
        if (controller.signal.aborted) return;
        setTestRequestNeedsRefresh(false);
        setSession(
          account ? { status: 'signed-in', account } : { status: 'signed-out' },
        );
      },
      () => {
        if (!controller.signal.aborted) setSession({ status: 'unavailable' });
      },
    );
    return () => controller.abort();
  }, [checkAttempt]);

  useEffect(() => {
    if (session.status !== 'checking') heading.current?.focus();
  }, [session.status]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingWrite.current) return;

    const fields = new FormData(event.currentTarget);
    pendingWrite.current = true;
    setBusy(true);
    setError('');
    try {
      const account = await signIn({
        email: String(fields.get('email') ?? ''),
        password: String(fields.get('password') ?? ''),
      });
      setTestRequestNeedsRefresh(false);
      setSession({ status: 'signed-in', account });
    } catch (failure) {
      setError(signInMessage(failure));
    } finally {
      pendingWrite.current = false;
      setBusy(false);
    }
  }

  async function endSession() {
    if (pendingWrite.current) return;

    pendingWrite.current = true;
    setTestRequestNeedsRefresh(true);
    setBusy(true);
    setError('');
    try {
      await signOut();
      setSession({ status: 'signed-out' });
    } catch {
      setError('Unable to confirm sign-out. Try signing out again.');
    } finally {
      pendingWrite.current = false;
      setBusy(false);
    }
  }

  const signedIn = session.status === 'signed-in';
  const admin = signedIn && session.account.role === 'admin';

  function refreshSession() {
    setError('');
    setSession({ status: 'checking' });
    setCheckAttempt((attempt) => attempt + 1);
  }

  return (
    <main className={styles.page}>
      <Stack
        className={admin ? styles.panel + ' ' + styles.admin : styles.panel}
        gap="lg"
      >
        <Title order={1} size="h2" ref={heading} tabIndex={-1}>
          {admin
            ? 'Quota administration'
            : signedIn
              ? 'Signed in'
              : 'Sign in to Rate Limiting'}
        </Title>
        {session.status === 'checking' && (
          <Text component="output">Checking your session…</Text>
        )}
        {session.status === 'unavailable' && (
          <>
            <Alert role="alert" color="red">
              Unable to check your session right now.
            </Alert>
            <Button
              className={styles.button}
              vars={buttonVars}
              onClick={refreshSession}
            >
              Retry session check
            </Button>
          </>
        )}
        {session.status === 'signed-out' && (
          <form onSubmit={submit} aria-busy={busy}>
            <Stack gap="md">
              <TextInput
                classNames={{ input: styles.input }}
                label="Email"
                name="email"
                type="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={254}
                required
                readOnly={busy}
              />
              <TextInput
                classNames={{ input: styles.input }}
                label="Password"
                name="password"
                type="password"
                autoComplete="current-password"
                maxLength={1024}
                required
                readOnly={busy}
              />
              {error && (
                <Alert role="alert" color="red">
                  {error}
                </Alert>
              )}
              <Button
                className={styles.button}
                vars={buttonVars}
                type="submit"
                loading={busy}
              >
                {busy ? 'Signing in…' : 'Sign in'}
              </Button>
            </Stack>
          </form>
        )}
        {signedIn && (
          <>
            <div className={styles.account}>
              <Text>{session.account.email}</Text>
              <Text className={styles.role}>Role: {session.account.role}</Text>
            </div>
            {error && (
              <Alert role="alert" color="red">
                {error}
              </Alert>
            )}
            <Button
              className={styles.button}
              vars={buttonVars}
              onClick={endSession}
              loading={busy}
            >
              {busy ? 'Signing out…' : 'Sign out'}
            </Button>
            {admin && !busy && (
              <AdminQuota
                key={session.account.id}
                actorId={session.account.id}
                onRefreshSession={refreshSession}
              />
            )}
            {session.account.role === 'user' && !busy && (
              <TestRequest
                key={session.account.id}
                accountId={session.account.id}
                needsRefresh={testRequestNeedsRefresh}
                onRequireRefresh={() => setTestRequestNeedsRefresh(true)}
                onRefreshSession={refreshSession}
              />
            )}
          </>
        )}
      </Stack>
    </main>
  );
}

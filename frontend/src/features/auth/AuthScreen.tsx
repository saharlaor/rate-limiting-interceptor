import { Alert, Button, Stack, Text, TextInput, Title } from '@mantine/core';
import type { ButtonProps } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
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

export function AuthScreen() {
  const [session, setSession] = useState<Session>({ status: 'checking' });
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingWrite = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getSession(controller.signal).then(
      (account) => {
        if (controller.signal.aborted) return;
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
              onClick={() => {
                setSession({ status: 'checking' });
                setCheckAttempt((attempt) => attempt + 1);
              }}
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
                onRefreshSession={() => {
                  setSession({ status: 'checking' });
                  setCheckAttempt((attempt) => attempt + 1);
                }}
              />
            )}
          </>
        )}
      </Stack>
    </main>
  );
}

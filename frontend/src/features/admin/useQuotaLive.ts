import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { openQuotaSocket } from './quota-live-socket';

type Decision = {
  outcome: 'admitted' | 'rejected' | 'bypassed';
  occurredAt: string;
};

type LiveState = {
  status: 'Live' | 'Reconnecting…' | 'Live updates unavailable';
  gap: boolean;
  events: (Decision & { sequence: number })[];
};

const initial: LiveState = { status: 'Reconnecting…', gap: false, events: [] };

export function useQuotaLive(
  actorId: string,
  generation: number,
  accountId: string | undefined,
  enabled: boolean,
  canRead: () => boolean,
  verified: boolean,
  onDenied: () => void,
  onDrop: () => void,
) {
  const client = useQueryClient();
  const selection = useMemo(
    () => ({ actorId, accountId, enabled }),
    [actorId, accountId, enabled],
  );
  const [snapshot, setSnapshot] = useState<{
    selection: typeof selection;
    state: LiveState;
  }>();
  const current = useRef({ generation, verified, canRead, onDenied, onDrop });
  useLayoutEffect(() => {
    current.current = { generation, verified, canRead, onDenied, onDrop };
  }, [generation, verified, canRead, onDenied, onDrop]);

  useLayoutEffect(() => {
    if (!enabled) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let refreshing = false;
    let dirty = false;
    let sequence = 0;
    let connected = false;
    function schedule() {
      if (!active || !current.current.verified || !current.current.canRead())
        return;
      dirty = true;
      if (refreshing || timer !== undefined) return;
      const read = current.current;
      const scope = {
        predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
          queryKey[0] === 'admin' &&
          queryKey[1] === actorId &&
          (queryKey[2] === 'accounts' || queryKey[2] === 'dashboard') &&
          queryKey[3] === read.generation,
      };
      timer = setTimeout(() => {
        timer = undefined;
        if (!active || !read.canRead()) return;
        dirty = false;
        refreshing = true;
        void client
          .cancelQueries(scope)
          .then(async () => {
            if (active && read.canRead()) await client.invalidateQueries(scope);
          })
          .finally(() => {
            refreshing = false;
            if (dirty) schedule();
          });
      }, 250);
    }

    let socket: ReturnType<typeof openQuotaSocket> | undefined;
    function setState(update: (previous: LiveState) => LiveState) {
      setSnapshot((previous) => ({
        selection,
        state: update(
          previous?.selection === selection ? previous.state : initial,
        ),
      }));
    }
    function loseConnection(status: LiveState['status']) {
      if (!active) return;
      const dropped = connected;
      connected = false;
      if (dropped) {
        clearTimeout(timer);
        timer = undefined;
        dirty = false;
        current.current.onDrop();
      }
      setState((previous) => ({
        ...previous,
        status,
        gap: previous.gap || dropped,
        events: dropped ? [] : previous.events,
      }));
    }
    function unavailable() {
      loseConnection('Live updates unavailable');
    }
    function deny() {
      if (!active) return;
      current.current.onDenied();
      socket?.disconnect();
    }
    function receive(event?: Decision) {
      schedule();
      if (
        !active ||
        !current.current.canRead() ||
        !current.current.verified ||
        !accountId ||
        !event ||
        !['admitted', 'rejected', 'bypassed'].includes(event.outcome) ||
        typeof event.occurredAt !== 'string' ||
        event.occurredAt.length !== 24 ||
        !Number.isFinite(Date.parse(event.occurredAt))
      )
        return;
      const entry = { ...event, sequence: ++sequence };
      setState((previous) => ({
        ...previous,
        events: [...previous.events.slice(-39), entry],
      }));
    }
    void import('./quota-live-socket')
      .then(({ openQuotaSocket }) => {
        if (!active || !current.current.canRead()) return;
        const connection = openQuotaSocket(actorId, accountId);
        socket = connection;
        connection.on('connect', () => {
          if (!active) return;
          connected = true;
          setState((previous) => ({ ...previous, status: 'Live' }));
          schedule();
        });
        connection.on('connect_error', (error: Error) => {
          if (error.message === 'admin session denied') deny();
          else
            loseConnection(
              connection.active ? 'Reconnecting…' : 'Live updates unavailable',
            );
        });
        connection.on('disconnect', (reason: string) => {
          if (reason === 'io server disconnect') deny();
          else loseConnection('Reconnecting…');
        });
        connection.on('rate:update', receive);
        connection.on('rate:limit_exceeded', receive);
        connection.io.on('reconnect_failed', unavailable);
        connection.connect();
      })
      .catch(unavailable);

    return () => {
      active = false;
      clearTimeout(timer);
      socket?.io.off('reconnect_failed', unavailable);
      socket?.removeAllListeners();
      socket?.disconnect();
    };
  }, [actorId, accountId, enabled, client, selection]);

  if (!enabled)
    return { ...initial, status: 'Live updates unavailable' } as const;
  const state = snapshot?.selection === selection ? snapshot.state : initial;
  return !verified && state.status === 'Live'
    ? { ...state, status: 'Reconnecting…' as const }
    : state;
}

import { io } from 'socket.io-client';

export function openQuotaSocket(actorId: string, accountId?: string) {
  return io({
    auth: { actorId, accountId },
    transports: ['websocket'],
    autoConnect: false,
    forceNew: true,
    reconnectionAttempts: 4,
    timeout: 4_000,
  });
}

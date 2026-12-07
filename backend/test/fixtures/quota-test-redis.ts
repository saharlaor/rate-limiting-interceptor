export function quotaTestRedisUrl(): string {
  const port = process.env.TEST_REDIS_PORT;
  if (
    !port ||
    !/^\d+$/.test(port) ||
    Number(port) <= 1024 ||
    Number(port) > 65535 ||
    Number(port) === 6379
  ) {
    throw new Error(
      'Set TEST_REDIS_PORT to the published loopback port of the isolated quota test Redis.',
    );
  }
  return `redis://127.0.0.1:${port}`;
}

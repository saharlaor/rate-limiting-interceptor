export const DEFAULT_HOURLY_QUOTA = 100;

export function quotaKey(accountId: string): string {
  return `rate-limiting-interceptor:quota:v1:${accountId}`;
}

export const QUOTA_WINDOW_LUA = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local windowEnd = (math.floor(now / 3600000) + 1) * 3600000
`;

export const READ_QUOTA_USAGE_LUA = `
local used = 0
local state = redis.call('GET', key)
if state then
  local savedEnd, savedUsed = string.match(state, '^(%d+):(%d+)$')
  if not savedEnd or tonumber(savedEnd) % 3600000 ~= 0 or tonumber(savedEnd) > windowEnd
    or tonumber(savedUsed) > 9007199254740991 then
    return redis.error_reply('Invalid quota state')
  end
  if tonumber(savedEnd) == windowEnd then
    used = tonumber(savedUsed)
  end
end
`;

export const SNAPSHOT_QUOTA_SCRIPT = `
${QUOTA_WINDOW_LUA}
local snapshot = {windowEnd, now}
for _, key in ipairs(KEYS) do
  ${READ_QUOTA_USAGE_LUA}
  snapshot[#snapshot + 1] = used
end
return snapshot
`;

export const ADMIT_QUOTA_SCRIPT = `
${QUOTA_WINDOW_LUA}
local key = KEYS[1]
${READ_QUOTA_USAGE_LUA}
local limit = tonumber(ARGV[1])

if used >= limit then
  return {0, 0, windowEnd, math.ceil((windowEnd - now) / 1000)}
end

used = used + 1
local expiry = string.format('%.0f', windowEnd)
redis.call('SET', KEYS[1], expiry .. ':' .. used, 'PXAT', expiry)
return {1, limit - used, windowEnd, 0}
`;

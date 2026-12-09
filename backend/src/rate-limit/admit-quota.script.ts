import { READ_QUOTA_POLICY_LUA } from './quota-policy.script.js';

export const MAX_WINDOW_BONUS = 1_000_000;

export function quotaKey(accountId: string): string {
  return `rate-limiting-interceptor:quota:v1:${accountId}`;
}

export function bonusKey(accountId: string): string {
  return `rate-limiting-interceptor:quota-bonus:v1:${accountId}`;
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

export const READ_QUOTA_BONUS_LUA = `
local bonus = 0
local bonusState = redis.call('GET', bonusKey)
if bonusState then
  local savedEnd, savedBonus = string.match(bonusState, '^([1-9]%d*):([1-9]%d*)$')
  if not savedEnd or tonumber(savedEnd) % 3600000 ~= 0 or tonumber(savedEnd) > windowEnd
    or tonumber(savedBonus) > ${MAX_WINDOW_BONUS} then
    return redis.error_reply('Invalid quota bonus')
  end
  if tonumber(savedEnd) == windowEnd then
    if redis.call('PEXPIRETIME', bonusKey) ~= windowEnd then
      return redis.error_reply('Invalid quota bonus expiry')
    end
    bonus = tonumber(savedBonus)
  end
end
`;

export const SNAPSHOT_QUOTA_SCRIPT = `
${QUOTA_WINDOW_LUA}
local snapshot = {windowEnd, now}
for index = 1, #KEYS, 3 do
  local key, bonusKey = KEYS[index], KEYS[index + 1]
  ${READ_QUOTA_USAGE_LUA}
  ${READ_QUOTA_BONUS_LUA}
  local policyKey = KEYS[index + 2]
  ${READ_QUOTA_POLICY_LUA}
  snapshot[#snapshot + 1] = used
  snapshot[#snapshot + 1] = bonus
  snapshot[#snapshot + 1] = base
  snapshot[#snapshot + 1] = pause
  snapshot[#snapshot + 1] = baseVersion
  snapshot[#snapshot + 1] = pauseVersion
end
return snapshot
`;

export const ADMIT_QUOTA_SCRIPT = `
${QUOTA_WINDOW_LUA}
local key = KEYS[1]
${READ_QUOTA_USAGE_LUA}
local bonusKey = KEYS[2]
${READ_QUOTA_BONUS_LUA}
local policyKey = KEYS[3]
${READ_QUOTA_POLICY_LUA}
local function decision(outcome, remaining, retryAfter)
  local reply = {outcome, remaining, windowEnd, retryAfter}
  if ARGV[1] == 'record' then reply[5] = now end
  return reply
end
local limit = base + bonus
if pause ~= 0 then
  return decision(2, math.max(0, limit - used), 0)
end

if used >= limit then
  return decision(0, 0, math.ceil((windowEnd - now) / 1000))
end

used = used + 1
local expiry = string.format('%.0f', windowEnd)
redis.call('SET', KEYS[1], expiry .. ':' .. used, 'PXAT', expiry)
return decision(1, limit - used, 0)
`;

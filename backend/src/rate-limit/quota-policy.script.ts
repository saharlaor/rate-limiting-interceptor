export const DEFAULT_HOURLY_QUOTA = 100;
export const MAX_BASE_LIMIT = 1_000_000;
export const ZERO_POLICY_VERSION = '0000000000000000000';
export const MAX_PAUSE_MINUTES = 7 * 24 * 60;

export function policyKey(accountId: string) {
  return `rate-limiting-interceptor:quota-policy:v1:${accountId}`;
}

export const READ_QUOTA_POLICY_LUA = `
local policy = redis.call('HMGET', policyKey, 'base', 'pause')
local function value(raw)
  if not raw then return '${ZERO_POLICY_VERSION}', nil end
  local version, payload = string.match(raw, '^(%d+):(%d+)$')
  if not version or #version ~= 19 or #payload > 15 then
    error('Invalid quota policy')
  end
  return version, tonumber(payload)
end
local baseVersion, base = value(policy[1])
local pauseVersion, pause = value(policy[2])
base = base or ${DEFAULT_HOURLY_QUOTA}
pause = pause or 0
if base < 1 or base > ${MAX_BASE_LIMIT} then error('Invalid base limit') end
if pause > 1 then
  local marker = 'pause:' .. pauseVersion
  if redis.call('HEXISTS', policyKey, marker) == 0 then
    pause = 0
  elseif pause <= now then
    redis.call('HDEL', policyKey, marker)
    pause = 0
  end
end
`;

// The fence and receipt share a single HSET so a Redis command error cannot
// leave a policy update without its receipt, or a receipt without the update.
export const WRITE_POLICY_SCRIPT = `
local key = KEYS[1]
local field, version, payload, receiptField, identity, mode, expectedVersion, sampledAt = unpack(ARGV)
local proposed = version .. ':' .. payload
local receipt = redis.call('HGET', key, receiptField)
if receipt and mode ~= 'restore' then
  local outcome, recorded = string.match(receipt, '^([^:]+):(.*)$')
  if recorded ~= identity then return redis.error_reply('Policy receipt mismatch') end
  return outcome
end
if mode == 'inspect' then return false end
local current = redis.call('HGET', key, field)
local saved = '${ZERO_POLICY_VERSION}'
if current then
  saved = string.match(current, '^(%d+):%d+$')
  if not saved or #saved ~= 19 then return redis.error_reply('Invalid policy fence') end
end
local equalRestore = mode == 'restore' and current == proposed
if mode == 'restore' then
  if not equalRestore and saved >= version then return 'superseded' end
else
  if saved == version then return redis.error_reply('Missing policy receipt') end
  if saved > version or saved ~= expectedVersion then
    redis.call('HSET', key, receiptField, 'superseded:' .. identity)
    return 'superseded'
  end
end
if field == 'pause' and tonumber(payload) > 1 then
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  local expiry = tonumber(payload)
  local marker = 'pause:' .. version
  if equalRestore and expiry > now then
    local markerExpiry = redis.call('HPEXPIRETIME', key, 'FIELDS', 1, marker)
    if markerExpiry[1] ~= expiry then return 'superseded' end
  end
  if mode == 'apply' then
    local outcome
    if expiry <= now then
      outcome = 'expired'
    elseif tonumber(sampledAt) > now or expiry > now + ${MAX_PAUSE_MINUTES * 60_000} then
      outcome = 'not_applied'
    end
    if outcome then
      redis.call('HSET', key, receiptField, outcome .. ':' .. identity)
      return outcome
    end
  end
  -- Only the committed version can see this marker. A failed commit leaves it inert.
  if not equalRestore and expiry > now then
    if mode == 'restore' and current then return 'superseded' end
    redis.call('HSETEX', key, 'PXAT', payload, 'FIELDS', 1, marker, '1')
  end
end
if equalRestore then return 'applied' end
if mode == 'restore' then
  redis.call('HSET', key, field, proposed)
else
  redis.call('HSET', key, field, proposed, receiptField, 'applied:' .. identity)
end
return 'applied'
`;

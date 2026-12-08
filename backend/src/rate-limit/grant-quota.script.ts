import {
  MAX_WINDOW_BONUS,
  QUOTA_WINDOW_LUA,
  READ_QUOTA_BONUS_LUA,
} from './admit-quota.script.js';

export function grantReceiptKey(operationId: string): string {
  return `rate-limiting-interceptor:admin-grant:v1:${operationId}`;
}

export const GRANT_QUOTA_SCRIPT = `
local receipt = redis.call('GET', KEYS[2])
local intent = 'add_extra_requests:' .. ARGV[1] .. ':' .. ARGV[2] .. ':' .. ARGV[3] .. ':' .. ARGV[4] .. ':'
if receipt then
  for _, outcome in ipairs({'applied', 'expired', 'cap_exceeded', 'not_applied'}) do
    if receipt == intent .. outcome then return outcome end
  end
  return redis.error_reply('Invalid grant receipt')
end
if ARGV[5] == 'inspect' then return false end

${QUOTA_WINDOW_LUA}
local intendedEnd = tonumber(ARGV[3])
local amount = tonumber(ARGV[4])
if not amount or amount ~= math.floor(amount) or amount < 1 or amount > ${MAX_WINDOW_BONUS} then
  return redis.error_reply('Invalid quota grant amount')
end
local function record(outcome)
  redis.call('SET', KEYS[2], intent .. outcome, 'EX', 86400)
  return outcome
end

if windowEnd > intendedEnd then return record('expired') end
if windowEnd < intendedEnd then return record('not_applied') end

local bonusKey = KEYS[1]
${READ_QUOTA_BONUS_LUA}
local total = bonus + amount
if total > ${MAX_WINDOW_BONUS} then return record('cap_exceeded') end

-- Lua does not roll back on command errors. Verify cleanup permission first.
if not redis.acl_check_cmd('DEL', KEYS[2]) then
  return redis.error_reply('Cannot roll back a grant receipt')
end
record('applied')
local updated = redis.pcall('SET', bonusKey, ARGV[3] .. ':' .. total, 'PXAT', ARGV[3])
if type(updated) == 'table' and updated.err then
  redis.call('DEL', KEYS[2])
  return updated
end
return 'applied'
`;

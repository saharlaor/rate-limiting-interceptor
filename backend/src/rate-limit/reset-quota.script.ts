import {
  QUOTA_WINDOW_LUA,
  READ_QUOTA_USAGE_LUA,
} from './admit-quota.script.js';

export function resetReceiptKey(operationId: string): string {
  return `rate-limiting-interceptor:admin-reset:v1:${operationId}`;
}

export const CURRENT_QUOTA_WINDOW_SCRIPT = `${QUOTA_WINDOW_LUA}
return windowEnd
`;

export const RESET_QUOTA_SCRIPT = `
local receipt = redis.call('GET', KEYS[2])
local intent = ARGV[1] .. ':' .. ARGV[2] .. ':'
if receipt then
  if receipt == intent .. 'applied' then return 'applied' end
  if receipt == intent .. 'expired' then return 'expired' end
  return redis.error_reply('Invalid reset receipt')
end
if ARGV[3] == 'inspect' then return false end

${QUOTA_WINDOW_LUA}
local intendedEnd = tonumber(ARGV[2])
if windowEnd < intendedEnd then
  return redis.error_reply('Quota window moved backwards')
end

local function record(outcome)
  redis.call('SET', KEYS[2], intent .. outcome, 'EX', 86400)
  return outcome
end

if windowEnd > intendedEnd then return record('expired') end

local key = KEYS[1]
${READ_QUOTA_USAGE_LUA}
-- Verify that rollback is permitted before creating an applied receipt.
if used > 0 and not redis.acl_check_cmd('DEL', KEYS[2]) then
  return redis.error_reply('Cannot roll back a reset receipt')
end
record('applied')
if used > 0 then
  -- Lua scripts isolate commands but do not roll back on command errors.
  -- Remove the receipt if the counter write is explicitly rejected.
  local updated = redis.pcall('SET', KEYS[1], ARGV[2] .. ':0', 'KEEPTTL')
  if type(updated) == 'table' and updated.err then
    redis.call('DEL', KEYS[2])
    return updated
  end
end
return 'applied'
`;

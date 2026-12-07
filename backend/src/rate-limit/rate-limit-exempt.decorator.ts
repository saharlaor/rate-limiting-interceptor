import { Reflector } from '@nestjs/core';

export const RateLimitExempt = Reflector.createDecorator<boolean>({
  transform: (value) => value ?? true,
});

import { SetMetadata } from '@nestjs/common';

// WHY THIS DECORATOR EXISTS: JwtAuthGuard is applied at the controller level and
// secures every route by default. Some routes (magic-link response, health check)
// must be reachable without a JWT. Rather than removing the guard, a route opts
// out with @Public(). The guard reads this metadata (key `isPublic`) and short-
// circuits to allow the request. This keeps "secure by default, opt out explicitly".
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

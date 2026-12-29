import { GetManyQuery } from '#common/dto/request/get-many-query.js';
import { GetManyReply } from '#common/dto/response/get-many-reply.js';

export function toGetMany<T>(items: T[], query: GetManyQuery): GetManyReply<T> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 10));
  const start = (page - 1) * pageSize;
  return { totalCount: items.length, items: items.slice(start, start + pageSize) };
}

import { BadRequestException } from '@nestjs/common';
import { GetManyQueryType } from '#common/dto/request/get-many-query.js';
import { Prisma } from '#common/infrastructure/database/generated/prisma/client.js';

type ModelArgs<T extends keyof Prisma.TypeMap['model']> =
  Prisma.TypeMap['model'][T]['operations']['findMany']['args'];
type ModelWhere<T extends keyof Prisma.TypeMap['model']> = NonNullable<ModelArgs<T>['where']>;
type ModelOrderBy<T extends keyof Prisma.TypeMap['model']> = NonNullable<ModelArgs<T>['orderBy']>;

/** Build validated, model-specific Prisma findMany arguments for a get-many query. */
export function buildFindManyArgs<T extends keyof Prisma.TypeMap['model']>(
  criteria: GetManyQueryType,
  options?: {
    where?: ModelWhere<T>;
    searchableFields?: readonly (keyof Prisma.TypeMap['model'][T]['fields'] & string)[];
    searchableWhere?: (term: string) => ModelWhere<T>;
    sortableFields?: readonly (keyof Prisma.TypeMap['model'][T]['fields'] & string)[];
    defaultSortBy?: keyof Prisma.TypeMap['model'][T]['fields'] & string;
    defaultSortOrder?: 'asc' | 'desc';
    defaultOrderBy?: ModelArgs<T>['orderBy'];
  },
): ModelArgs<T> {
  const page = criteria.page ?? 1;
  const pageSize = criteria.pageSize ?? 10;
  const { sortBy, sortOrder = 'asc', search } = criteria;

  if (!Number.isInteger(page) || page < 1) {
    throw new BadRequestException('page must be a positive integer');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new BadRequestException('pageSize must be an integer between 1 and 100');
  }
  const sortableFields: readonly string[] = options?.sortableFields ?? [];
  if (sortBy && !sortableFields.includes(sortBy)) {
    throw new BadRequestException(
      sortableFields.length > 0
        ? `sortBy '${sortBy}' is not supported; supported: ${sortableFields.join(', ')}`
        : `sortBy is not supported for this collection`,
    );
  }

  const conditions: ModelWhere<T>[] = [];
  if (options?.where && Object.keys(options.where).length > 0) conditions.push(options.where);
  if (search) {
    if (options?.searchableFields?.length) {
      const OR = options.searchableFields.map((field) => ({ [field]: { contains: search } }));
      conditions.push({ OR } as ModelWhere<T>);
    } else if (options?.searchableWhere) {
      conditions.push(options.searchableWhere(search));
    } else {
      throw new BadRequestException('search is not supported for this collection');
    }
  }

  const orderField = sortBy ?? options?.defaultSortBy;
  const orderDirection = sortBy ? sortOrder : (options?.defaultSortOrder ?? sortOrder);
  const orderBy: ModelOrderBy<T> | undefined = sortBy
    ? ([{ [sortBy]: sortOrder }, ...(sortBy === 'id' ? [] : [{ id: 'asc' }])] as ModelOrderBy<T>)
    : (options?.defaultOrderBy ??
      (orderField
        ? ([{ [orderField]: orderDirection }, ...(orderField === 'id' ? [] : [{ id: 'asc' }])] as ModelOrderBy<T>)
        : undefined));
  const args = {
    skip: (page - 1) * pageSize,
    take: pageSize,
    ...(orderBy ? { orderBy } : {}),
    ...(conditions.length === 1
      ? { where: conditions[0] }
      : conditions.length > 1
        ? { where: { AND: conditions } as ModelWhere<T> }
        : {}),
  } as unknown as ModelArgs<T>;
  return args;
}

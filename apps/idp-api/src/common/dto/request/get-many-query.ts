// get-many-query.request.ts
import { IsOptional, IsIn, IsString, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { applyDecorators } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';

export class GetManyQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 10;

  @IsOptional()
  @IsString()
  sortBy?: string;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'asc';

  @IsOptional()
  @IsString()
  search?: string;
}

/** Shared get-many query parameters (runtime-validated against each collection's whitelist). */
export function ApiGetManyQuery(options?: { sortBy?: readonly string[] }) {
  return applyDecorators(
    ApiQuery({ name: 'page', required: false, type: Number, schema: { type: 'integer', minimum: 1, default: 1 } }),
    ApiQuery({ name: 'pageSize', required: false, type: Number, schema: { type: 'integer', minimum: 1, maximum: 100, default: 10 } }),
    ApiQuery(
      options?.sortBy
        ? { name: 'sortBy', required: false, enum: [...options.sortBy] }
        : { name: 'sortBy', required: false, type: String },
    ),
    ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'], default: 'asc' }),
    ApiQuery({ name: 'search', required: false, type: String }),
  );
}

/**
 * Shared get-many query params as seen by services. `sortBy` stays `string`
 * at this boundary (it arrives untyped over HTTP) and is validated at runtime
 * against the collection's `sortableFields` whitelist by buildFindManyArgs.
 */
export type GetManyQueryType = {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  search?: string;
};

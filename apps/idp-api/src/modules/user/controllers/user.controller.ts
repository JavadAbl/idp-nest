import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiTags, ApiOperation, ApiOkResponse, ApiCreatedResponse, ApiQuery } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { UserDto } from '../dto/response/user.dto.js';
import { UserCreateLocalDto } from '../dto/request/user-create.dto.js';
import { UserUpdateDto } from '../dto/request/user-update.dto.js';
import { UsersService } from '../services/user.service.js';
import { GetManyReply } from '#common/dto/response/get-many-reply.js';
import { GetManyQuery } from '#common/dto/request/get-many-query.js';
import { UseGuards } from '@nestjs/common';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';

/**
 * Admin user management (docs/03). In Phase 1 these endpoints are protected by
 * network position / a bootstrap admin token; the idp.admin.* claims guard
 * lands with the claims module's admin surface (Phase 2).
 */
@ApiTags('Users')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.users)
@Controller('Users')
export class UserController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'List canonical users (admin)' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 }, description: '1-based page number' })
  @ApiQuery({ name: 'pageSize', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 }, description: 'Items per page (capped at 100)' })
  @ApiQuery({ name: 'search', required: false, schema: { type: 'string' }, description: 'Substring match on username / email / displayName' })
  @ApiQuery({ name: 'source', required: false, enum: ['ad', 'local'], description: 'Filter by identity source' })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'disabled'], description: 'Filter by IdP status' })
  userGetMany(
    @Query() query: GetManyQuery,
    @Query('source') source?: 'ad' | 'local',
    @Query('status') status?: 'active' | 'disabled',
  ): Promise<GetManyReply<UserDto>> {
    return this.usersService
      .userGetMany({
        page: query.page,
        pageSize: query.pageSize,
        search: query.search,
        // Coerce defensively: the query string is untyped at runtime, and an
        // unknown value must not silently produce an empty list.
        ...(source === 'ad' || source === 'local' ? { source } : {}),
        ...(status === 'active' || status === 'disabled' ? { status } : {}),
      })
      .then(({ items, totalCount }) => ({
        totalCount,
        items: plainToInstance(UserDto, items, { excludeExtraneousValues: false }),
      }));
  }

  @Get(':userId')
  @ApiOperation({ summary: 'Get a single user by id (admin)' })
  @ApiOkResponse({ description: 'Successfully retrieved user', type: UserDto })
  async userGetById(@Param('userId') id: string): Promise<UserDto> {
    const user = await this.usersService.userGetById(id);
    return plainToInstance(UserDto, user, { excludeExtraneousValues: false });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a local (non-AD) user (admin)' })
  @ApiCreatedResponse({ description: 'User successfully created', type: UserDto })
  async userCreate(@Body() payload: UserCreateLocalDto, @Req() req: AdminRequest): Promise<UserDto> {
    const actor = req.admin?.sub ?? 'bootstrap-admin';
    const user = await this.usersService.userCreateLocal({ ...payload, createdBy: actor });
    return plainToInstance(UserDto, user, { excludeExtraneousValues: false });
  }

  @Patch(':userId')
  @ApiOperation({
    summary: 'Update a user: profile (local only), status, or password (local only) (admin)',
    description:
      'Status applies to every source and is ANDed with the AD directory state at login. ' +
      'Profile fields and password are local-only; AD accounts are read-only here (409).',
  })
  async userUpdate(
    @Param('userId') id: string,
    @Body() payload: UserUpdateDto,
    @Req() req: AdminRequest,
  ): Promise<UserDto> {
    const actor = req.admin?.sub ?? 'bootstrap-admin';
    const updated = await this.usersService.userAdminUpdate(
      id,
      {
        ...(payload.username !== undefined ? { username: payload.username } : {}),
        ...(payload.email !== undefined ? { email: payload.email } : {}),
        ...(payload.displayName !== undefined ? { displayName: payload.displayName } : {}),
        ...(payload.status !== undefined ? { status: payload.status } : {}),
        ...(payload.password !== undefined ? { password: payload.password } : {}),
      },
      actor,
    );
    const full = await this.usersService.userGetById(updated.id);
    return plainToInstance(UserDto, full ?? updated, { excludeExtraneousValues: false });
  }
}

type AdminRequest = Request & { admin?: { sub: string } };

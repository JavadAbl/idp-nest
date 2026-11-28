import { Exclude, Expose } from 'class-transformer';

@Exclude()
export class UserDto {
  @Expose()
  id: string;

  @Expose()
  source: string; // 'ad' | 'local'

  @Expose()
  username: string;

  @Expose()
  email?: string;

  @Expose()
  displayName?: string;

  @Expose()
  status: string;

  @Expose()
  createdAt: Date;
}

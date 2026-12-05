import { Exclude, Expose } from 'class-transformer';

@Exclude()
export class UserDto {
  @Expose()
  id: string;

  @Expose()
  source: string; // 'ad' | 'local'

  @Expose()
  externalId?: string; // AD objectSid (textual); null for local users

  @Expose()
  username: string;

  @Expose()
  email?: string;

  @Expose()
  displayName?: string;

  @Expose()
  status: string;

  /** AD state from the last directory sync (docs/03); always true for local users. */
  @Expose()
  adEnabled: boolean;

  @Expose()
  adSyncedAt?: Date;

  @Expose()
  createdAt: Date;
}

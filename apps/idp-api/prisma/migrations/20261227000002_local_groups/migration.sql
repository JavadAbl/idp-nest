BEGIN TRY

BEGIN TRAN;

-- AlterTable: AdGroup gains a source ('ad' | 'local'). Every existing row was
-- auto-provisioned from AD memberOf, so the default backfills correctly.
ALTER TABLE [dbo].[AdGroup] ADD [source] NVARCHAR(20) NOT NULL CONSTRAINT [AdGroup_source_df] DEFAULT 'ad';

-- CreateTable: manual membership for local groups (source='local'), kept
-- separate from UserAdGroup so directory sync can never touch it.
CREATE TABLE [dbo].[LocalGroupMember] (
    [id] NVARCHAR(36) NOT NULL,
    [adGroupId] NVARCHAR(36) NOT NULL,
    [userId] NVARCHAR(36) NOT NULL,
    [addedBy] NVARCHAR(100) NOT NULL,
    [addedAt] DATETIME2 NOT NULL CONSTRAINT [LocalGroupMember_addedAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [LocalGroupMember_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [LocalGroupMember_adGroupId_userId_key] UNIQUE NONCLUSTERED ([adGroupId],[userId])
);

-- CreateIndex
CREATE INDEX [AdGroup_source_idx] ON [dbo].[AdGroup]([source]);

-- CreateIndex
CREATE INDEX [LocalGroupMember_userId_idx] ON [dbo].[LocalGroupMember]([userId]);

-- AddForeignKey
ALTER TABLE [dbo].[LocalGroupMember] ADD CONSTRAINT [LocalGroupMember_adGroupId_fkey] FOREIGN KEY ([adGroupId]) REFERENCES [dbo].[AdGroup]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[LocalGroupMember] ADD CONSTRAINT [LocalGroupMember_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT TRAN;

END TRY
BEGIN CATCH
    ROLLBACK TRAN;
    THROW;
END CATCH

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[AdSyncRun] ADD [groupsUpdated] INT NOT NULL CONSTRAINT [AdSyncRun_groupsUpdated_df] DEFAULT 0;
ALTER TABLE [dbo].[AdSyncRun] ADD [groupsCreated] INT NOT NULL CONSTRAINT [AdSyncRun_groupsCreated_df] DEFAULT 0;

-- CreateTable
CREATE TABLE [dbo].[AdGroup] (
    [id] NVARCHAR(36) NOT NULL,
    [groupKey] NVARCHAR(200) NOT NULL,
    [groupName] NVARCHAR(200) NOT NULL,
    [status] NVARCHAR(20) NOT NULL CONSTRAINT [AdGroup_status_df] DEFAULT 'active',
    [createdBy] NVARCHAR(100) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [AdGroup_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [AdGroup_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [AdGroup_groupKey_key] UNIQUE NONCLUSTERED ([groupKey])
);

-- CreateTable
CREATE TABLE [dbo].[AdGroupNamespace] (
    [id] NVARCHAR(36) NOT NULL,
    [adGroupId] NVARCHAR(36) NOT NULL,
    [service] NVARCHAR(100) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [AdGroupNamespace_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [AdGroupNamespace_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [AdGroupNamespace_adGroupId_service_key] UNIQUE NONCLUSTERED ([adGroupId],[service])
);

-- CreateTable
CREATE TABLE [dbo].[AdGroupRole] (
    [id] NVARCHAR(36) NOT NULL,
    [adGroupId] NVARCHAR(36) NOT NULL,
    [roleId] NVARCHAR(36) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [AdGroupRole_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [AdGroupRole_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [AdGroupRole_adGroupId_roleId_key] UNIQUE NONCLUSTERED ([adGroupId],[roleId])
);

-- CreateTable
CREATE TABLE [dbo].[AdGroupClaim] (
    [id] NVARCHAR(36) NOT NULL,
    [adGroupId] NVARCHAR(36) NOT NULL,
    [claimKey] NVARCHAR(200) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [AdGroupClaim_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [AdGroupClaim_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [AdGroupClaim_adGroupId_claimKey_key] UNIQUE NONCLUSTERED ([adGroupId],[claimKey])
);

-- CreateTable
CREATE TABLE [dbo].[UserAdGroup] (
    [id] NVARCHAR(36) NOT NULL,
    [userId] NVARCHAR(36) NOT NULL,
    [groupKey] NVARCHAR(200) NOT NULL,
    [groupName] NVARCHAR(200) NOT NULL,
    [dn] NVARCHAR(max),
    [seenAt] DATETIME2 NOT NULL CONSTRAINT [UserAdGroup_seenAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [UserAdGroup_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [UserAdGroup_userId_groupKey_key] UNIQUE NONCLUSTERED ([userId],[groupKey])
);

-- CreateIndex
CREATE INDEX [AdGroup_status_idx] ON [dbo].[AdGroup]([status]);

-- CreateIndex
CREATE INDEX [AdGroupNamespace_service_idx] ON [dbo].[AdGroupNamespace]([service]);

-- CreateIndex
CREATE INDEX [AdGroupRole_roleId_idx] ON [dbo].[AdGroupRole]([roleId]);

-- CreateIndex
CREATE INDEX [AdGroupClaim_claimKey_idx] ON [dbo].[AdGroupClaim]([claimKey]);

-- CreateIndex
CREATE INDEX [UserAdGroup_groupKey_idx] ON [dbo].[UserAdGroup]([groupKey]);

-- AddForeignKey
ALTER TABLE [dbo].[AdGroupNamespace] ADD CONSTRAINT [AdGroupNamespace_adGroupId_fkey] FOREIGN KEY ([adGroupId]) REFERENCES [dbo].[AdGroup]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[AdGroupRole] ADD CONSTRAINT [AdGroupRole_adGroupId_fkey] FOREIGN KEY ([adGroupId]) REFERENCES [dbo].[AdGroup]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[AdGroupRole] ADD CONSTRAINT [AdGroupRole_roleId_fkey] FOREIGN KEY ([roleId]) REFERENCES [dbo].[Role]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[AdGroupClaim] ADD CONSTRAINT [AdGroupClaim_adGroupId_fkey] FOREIGN KEY ([adGroupId]) REFERENCES [dbo].[AdGroup]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[UserAdGroup] ADD CONSTRAINT [UserAdGroup_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: one AdGroup per distinct GroupClaimRule.groupName, then its claim keys.
INSERT INTO [dbo].[AdGroup] ([id], [groupKey], [groupName], [status], [createdBy], [createdAt], [updatedAt])
SELECT
    LOWER(CONVERT(NVARCHAR(36), NEWID())),
    LOWER(LTRIM(RTRIM([groupName]))),
    LTRIM(RTRIM([groupName])),
    'active',
    'migrate',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM (SELECT DISTINCT LTRIM(RTRIM([groupName])) AS [groupName] FROM [dbo].[GroupClaimRule]) AS g;

INSERT INTO [dbo].[AdGroupClaim] ([id], [adGroupId], [claimKey], [createdAt])
SELECT
    LOWER(CONVERT(NVARCHAR(36), NEWID())),
    g.[id],
    r.[claimKey],
    CURRENT_TIMESTAMP
FROM [dbo].[GroupClaimRule] r
JOIN [dbo].[AdGroup] g ON g.[groupKey] = LOWER(LTRIM(RTRIM(r.[groupName])));

-- Backfill: groups already observed in UserAdGroup get an AdGroup row too
-- (groups are now auto-provisioned from the directory, no manual add).
INSERT INTO [dbo].[AdGroup] ([id], [groupKey], [groupName], [status], [createdBy], [createdAt], [updatedAt])
SELECT
    LOWER(CONVERT(NVARCHAR(36), NEWID())),
    u.[groupKey],
    MAX(u.[groupName]),
    'active',
    'migrate',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM [dbo].[UserAdGroup] u
WHERE NOT EXISTS (SELECT 1 FROM [dbo].[AdGroup] g WHERE g.[groupKey] = u.[groupKey])
GROUP BY u.[groupKey];

-- DropTable (superseded by AdGroup/AdGroupClaim)
DROP TABLE [dbo].[GroupClaimRule];

COMMIT TRAN;

END TRY
BEGIN CATCH
    ROLLBACK TRAN;
    THROW;
END CATCH

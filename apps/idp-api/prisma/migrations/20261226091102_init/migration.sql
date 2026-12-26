BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[User] (
    [id] NVARCHAR(36) NOT NULL,
    [source] NVARCHAR(16) NOT NULL,
    [externalId] NVARCHAR(200),
    [username] NVARCHAR(200) NOT NULL,
    [email] NVARCHAR(320),
    [displayName] NVARCHAR(300),
    [status] NVARCHAR(20) NOT NULL CONSTRAINT [User_status_df] DEFAULT 'active',
    [createdBy] NVARCHAR(100),
    [adEnabled] BIT NOT NULL CONSTRAINT [User_adEnabled_df] DEFAULT 1,
    [adSyncedAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [User_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [User_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [User_username_key] UNIQUE NONCLUSTERED ([username])
);

-- CreateTable
CREATE TABLE [dbo].[UserNamespace] (
    [id] NVARCHAR(36) NOT NULL,
    [userId] NVARCHAR(36) NOT NULL,
    [service] NVARCHAR(100) NOT NULL,
    [assignedBy] NVARCHAR(100) NOT NULL CONSTRAINT [UserNamespace_assignedBy_df] DEFAULT 'admin',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [UserNamespace_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [UserNamespace_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [UserNamespace_userId_service_key] UNIQUE NONCLUSTERED ([userId],[service])
);

-- CreateTable
CREATE TABLE [dbo].[AdSyncRun] (
    [id] NVARCHAR(36) NOT NULL,
    [trigger] NVARCHAR(40) NOT NULL,
    [status] NVARCHAR(20) NOT NULL CONSTRAINT [AdSyncRun_status_df] DEFAULT 'running',
    [startedAt] DATETIME2 NOT NULL CONSTRAINT [AdSyncRun_startedAt_df] DEFAULT CURRENT_TIMESTAMP,
    [finishedAt] DATETIME2,
    [created] INT NOT NULL CONSTRAINT [AdSyncRun_created_df] DEFAULT 0,
    [updated] INT NOT NULL CONSTRAINT [AdSyncRun_updated_df] DEFAULT 0,
    [disabled] INT NOT NULL CONSTRAINT [AdSyncRun_disabled_df] DEFAULT 0,
    [reenabled] INT NOT NULL CONSTRAINT [AdSyncRun_reenabled_df] DEFAULT 0,
    [rebound] INT NOT NULL CONSTRAINT [AdSyncRun_rebound_df] DEFAULT 0,
    [skipped] INT NOT NULL CONSTRAINT [AdSyncRun_skipped_df] DEFAULT 0,
    [error] NVARCHAR(max),
    CONSTRAINT [AdSyncRun_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[LocalCredential] (
    [userId] NVARCHAR(36) NOT NULL,
    [passwordHash] NVARCHAR(255) NOT NULL,
    [failedAttempts] INT NOT NULL CONSTRAINT [LocalCredential_failedAttempts_df] DEFAULT 0,
    [lockedUntil] DATETIME2,
    [changedAt] DATETIME2 NOT NULL CONSTRAINT [LocalCredential_changedAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [LocalCredential_pkey] PRIMARY KEY CLUSTERED ([userId])
);

-- CreateTable
CREATE TABLE [dbo].[ClaimCatalogEntry] (
    [id] NVARCHAR(36) NOT NULL,
    [key] NVARCHAR(200) NOT NULL,
    [service] NVARCHAR(100) NOT NULL,
    [controller] NVARCHAR(150) NOT NULL,
    [action] NVARCHAR(150) NOT NULL,
    [title] NVARCHAR(300),
    [status] NVARCHAR(20) NOT NULL CONSTRAINT [ClaimCatalogEntry_status_df] DEFAULT 'approved',
    [source] NVARCHAR(20) NOT NULL CONSTRAINT [ClaimCatalogEntry_source_df] DEFAULT 'admin',
    [syncedAt] DATETIME2 NOT NULL CONSTRAINT [ClaimCatalogEntry_syncedAt_df] DEFAULT CURRENT_TIMESTAMP,
    [registeredBy] NVARCHAR(100),
    [registeredAt] DATETIME2,
    CONSTRAINT [ClaimCatalogEntry_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [ClaimCatalogEntry_key_key] UNIQUE NONCLUSTERED ([key])
);

-- CreateTable
CREATE TABLE [dbo].[Grant] (
    [id] NVARCHAR(36) NOT NULL,
    [userId] NVARCHAR(36) NOT NULL,
    [claimKey] NVARCHAR(200) NOT NULL,
    [grantedBy] NVARCHAR(100) NOT NULL,
    [reason] NVARCHAR(500),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [Grant_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [Grant_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [Grant_userId_claimKey_key] UNIQUE NONCLUSTERED ([userId],[claimKey])
);

-- CreateTable
CREATE TABLE [dbo].[Role] (
    [id] NVARCHAR(36) NOT NULL,
    [name] NVARCHAR(100) NOT NULL,
    [description] NVARCHAR(500),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [Role_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [Role_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [Role_name_key] UNIQUE NONCLUSTERED ([name])
);

-- CreateTable
CREATE TABLE [dbo].[RoleClaim] (
    [id] NVARCHAR(36) NOT NULL,
    [roleId] NVARCHAR(36) NOT NULL,
    [claimKey] NVARCHAR(200) NOT NULL,
    [addedBy] NVARCHAR(100) NOT NULL CONSTRAINT [RoleClaim_addedBy_df] DEFAULT 'admin',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [RoleClaim_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [RoleClaim_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [RoleClaim_roleId_claimKey_key] UNIQUE NONCLUSTERED ([roleId],[claimKey])
);

-- CreateTable
CREATE TABLE [dbo].[UserRole] (
    [id] NVARCHAR(36) NOT NULL,
    [userId] NVARCHAR(36) NOT NULL,
    [roleId] NVARCHAR(36) NOT NULL,
    [assignedBy] NVARCHAR(100) NOT NULL CONSTRAINT [UserRole_assignedBy_df] DEFAULT 'admin',
    [reason] NVARCHAR(500),
    [assignedAt] DATETIME2 NOT NULL CONSTRAINT [UserRole_assignedAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [UserRole_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [UserRole_userId_roleId_key] UNIQUE NONCLUSTERED ([userId],[roleId])
);

-- CreateTable
CREATE TABLE [dbo].[Scope] (
    [id] NVARCHAR(36) NOT NULL,
    [name] NVARCHAR(100) NOT NULL,
    [description] NVARCHAR(500),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [Scope_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [Scope_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [Scope_name_key] UNIQUE NONCLUSTERED ([name])
);

-- CreateTable
CREATE TABLE [dbo].[ScopeService] (
    [id] NVARCHAR(36) NOT NULL,
    [scopeId] NVARCHAR(36) NOT NULL,
    [service] NVARCHAR(100) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [ScopeService_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [ScopeService_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [ScopeService_scopeId_service_key] UNIQUE NONCLUSTERED ([scopeId],[service])
);

-- CreateTable
CREATE TABLE [dbo].[ClientScope] (
    [id] NVARCHAR(36) NOT NULL,
    [clientId] NVARCHAR(36) NOT NULL,
    [scopeId] NVARCHAR(36) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [ClientScope_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [ClientScope_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [ClientScope_clientId_scopeId_key] UNIQUE NONCLUSTERED ([clientId],[scopeId])
);

-- CreateTable
CREATE TABLE [dbo].[OidcClient] (
    [id] NVARCHAR(36) NOT NULL,
    [clientId] NVARCHAR(100) NOT NULL,
    [clientName] NVARCHAR(200) NOT NULL,
    [clientSecret] NVARCHAR(255) NOT NULL,
    [redirectUris] NVARCHAR(max) NOT NULL,
    [postLogoutRedirectUris] NVARCHAR(max) NOT NULL CONSTRAINT [OidcClient_postLogoutRedirectUris_df] DEFAULT '[]',
    [serviceNamespace] NVARCHAR(100) NOT NULL,
    [brokerKey] NVARCHAR(255),
    [backchannelLogoutUris] NVARCHAR(max) NOT NULL CONSTRAINT [OidcClient_backchannelLogoutUris_df] DEFAULT '[]',
    [trusted] BIT NOT NULL CONSTRAINT [OidcClient_trusted_df] DEFAULT 0,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [OidcClient_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [OidcClient_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [OidcClient_clientId_key] UNIQUE NONCLUSTERED ([clientId]),
    CONSTRAINT [OidcClient_serviceNamespace_key] UNIQUE NONCLUSTERED ([serviceNamespace])
);

-- CreateTable
CREATE TABLE [dbo].[Session] (
    [id] NVARCHAR(100) NOT NULL,
    [userId] NVARCHAR(36) NOT NULL,
    [status] NVARCHAR(20) NOT NULL CONSTRAINT [Session_status_df] DEFAULT 'active',
    [clientIds] NVARCHAR(max) NOT NULL CONSTRAINT [Session_clientIds_df] DEFAULT '[]',
    [ip] NVARCHAR(64),
    [userAgent] NVARCHAR(500),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [Session_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [lastRefreshAt] DATETIME2 NOT NULL CONSTRAINT [Session_lastRefreshAt_df] DEFAULT CURRENT_TIMESTAMP,
    [expiresAt] DATETIME2 NOT NULL,
    [revokedBy] NVARCHAR(100),
    [revokedAt] DATETIME2,
    CONSTRAINT [Session_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[BrokerEvent] (
    [id] NVARCHAR(36) NOT NULL,
    [direction] NVARCHAR(20) NOT NULL,
    [event] NVARCHAR(100) NOT NULL,
    [service] NVARCHAR(100),
    [consumed] BIT NOT NULL CONSTRAINT [BrokerEvent_consumed_df] DEFAULT 0,
    [error] NVARCHAR(max),
    [payload] NVARCHAR(max) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [BrokerEvent_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [BrokerEvent_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[SecurityEvent] (
    [id] NVARCHAR(36) NOT NULL,
    [type] NVARCHAR(50) NOT NULL,
    [userId] NVARCHAR(36),
    [username] NVARCHAR(200),
    [ip] NVARCHAR(64),
    [detail] NVARCHAR(max) NOT NULL CONSTRAINT [SecurityEvent_detail_df] DEFAULT '{}',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [SecurityEvent_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [SecurityEvent_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[GroupClaimRule] (
    [id] NVARCHAR(36) NOT NULL,
    [groupName] NVARCHAR(200) NOT NULL,
    [claimKey] NVARCHAR(200) NOT NULL,
    [approvedBy] NVARCHAR(100) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [GroupClaimRule_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [GroupClaimRule_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [GroupClaimRule_groupName_claimKey_key] UNIQUE NONCLUSTERED ([groupName],[claimKey])
);

-- CreateTable
CREATE TABLE [dbo].[AppSetting] (
    [key] NVARCHAR(100) NOT NULL,
    [value] NVARCHAR(max) NOT NULL,
    [updatedBy] NVARCHAR(100) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [AppSetting_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [AppSetting_pkey] PRIMARY KEY CLUSTERED ([key])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [User_source_status_idx] ON [dbo].[User]([source], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [User_source_adSyncedAt_idx] ON [dbo].[User]([source], [adSyncedAt]);

-- CreateIndex
CREATE UNIQUE NONCLUSTERED INDEX [User_source_externalId_key] ON [dbo].[User]([source], [externalId]) WHERE ([externalId] IS NOT NULL);

-- CreateIndex
CREATE NONCLUSTERED INDEX [UserNamespace_service_idx] ON [dbo].[UserNamespace]([service]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [AdSyncRun_startedAt_idx] ON [dbo].[AdSyncRun]([startedAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [ClaimCatalogEntry_service_source_status_idx] ON [dbo].[ClaimCatalogEntry]([service], [source], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [Grant_userId_idx] ON [dbo].[Grant]([userId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [Role_name_idx] ON [dbo].[Role]([name]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [RoleClaim_claimKey_idx] ON [dbo].[RoleClaim]([claimKey]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [UserRole_roleId_idx] ON [dbo].[UserRole]([roleId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [ScopeService_service_idx] ON [dbo].[ScopeService]([service]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [ClientScope_scopeId_idx] ON [dbo].[ClientScope]([scopeId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [Session_userId_status_idx] ON [dbo].[Session]([userId], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [BrokerEvent_event_createdAt_idx] ON [dbo].[BrokerEvent]([event], [createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [BrokerEvent_direction_createdAt_idx] ON [dbo].[BrokerEvent]([direction], [createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [SecurityEvent_type_createdAt_idx] ON [dbo].[SecurityEvent]([type], [createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [SecurityEvent_userId_createdAt_idx] ON [dbo].[SecurityEvent]([userId], [createdAt]);

-- AddForeignKey
ALTER TABLE [dbo].[UserNamespace] ADD CONSTRAINT [UserNamespace_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[LocalCredential] ADD CONSTRAINT [LocalCredential_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[Grant] ADD CONSTRAINT [Grant_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[RoleClaim] ADD CONSTRAINT [RoleClaim_roleId_fkey] FOREIGN KEY ([roleId]) REFERENCES [dbo].[Role]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[UserRole] ADD CONSTRAINT [UserRole_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[UserRole] ADD CONSTRAINT [UserRole_roleId_fkey] FOREIGN KEY ([roleId]) REFERENCES [dbo].[Role]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[ScopeService] ADD CONSTRAINT [ScopeService_scopeId_fkey] FOREIGN KEY ([scopeId]) REFERENCES [dbo].[Scope]([id]) ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[ClientScope] ADD CONSTRAINT [ClientScope_clientId_fkey] FOREIGN KEY ([clientId]) REFERENCES [dbo].[OidcClient]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[ClientScope] ADD CONSTRAINT [ClientScope_scopeId_fkey] FOREIGN KEY ([scopeId]) REFERENCES [dbo].[Scope]([id]) ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE [dbo].[Session] ADD CONSTRAINT [Session_userId_fkey] FOREIGN KEY ([userId]) REFERENCES [dbo].[User]([id]) ON DELETE NO ACTION ON UPDATE CASCADE;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

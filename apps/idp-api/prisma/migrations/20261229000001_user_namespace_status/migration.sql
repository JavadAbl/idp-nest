BEGIN TRY

BEGIN TRAN;

-- Per-namespace user activation (docs/06): a membership row carries its own
-- active/disabled status so a trusted client or the admin console can disable
-- a user in one namespace without affecting the others. Existing rows start
-- active; User.status remains the account-level override.
ALTER TABLE [dbo].[UserNamespace] ADD [status] NVARCHAR(20) NOT NULL CONSTRAINT [UserNamespace_status_df] DEFAULT N'active';
ALTER TABLE [dbo].[UserNamespace] ADD [statusUpdatedBy] NVARCHAR(100);
ALTER TABLE [dbo].[UserNamespace] ADD [statusUpdatedAt] DATETIME2;

COMMIT TRAN;

END TRY
BEGIN CATCH
    ROLLBACK TRAN;
    THROW;
END CATCH

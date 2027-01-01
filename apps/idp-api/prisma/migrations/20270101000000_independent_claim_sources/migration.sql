-- Keep direct, role, group-claim, and group-role patterns in their own
-- source tables. Older reconciliation copied group rules into user rows.
DELETE FROM [Grant] WHERE [grantedBy] = N'group-rule';
DELETE FROM [UserRole] WHERE [assignedBy] = N'group-rule';

-- A role keeps its namespace even when its claim pattern is later cleared.
ALTER TABLE [Role] ADD [namespace] NVARCHAR(100) NULL;
UPDATE [Role]
SET [namespace] = COALESCE(
  (
    SELECT TOP (1)
      CASE
        WHEN CHARINDEX(N'.', [RoleClaim].[claimKey]) = 0 THEN [RoleClaim].[claimKey]
        ELSE LEFT([RoleClaim].[claimKey], CHARINDEX(N'.', [RoleClaim].[claimKey]) - 1)
      END
    FROM [RoleClaim]
    WHERE [RoleClaim].[roleId] = [Role].[id]
    ORDER BY [RoleClaim].[claimKey]
  ),
  N'legacy'
);
ALTER TABLE [Role] ALTER COLUMN [namespace] NVARCHAR(100) NOT NULL;

-- Source patterns store only the highest explicit wildcard. A descendant
-- under an ancestor wildcard cannot change effective access and is redundant.
DELETE child
FROM [Grant] AS child
WHERE EXISTS (
  SELECT 1 FROM [Grant] AS parent
  WHERE parent.[userId] = child.[userId]
    AND LEFT(child.[claimKey], LEN(parent.[claimKey]) + 1) = parent.[claimKey] + N'.'
);

DELETE child
FROM [RoleClaim] AS child
WHERE EXISTS (
  SELECT 1 FROM [RoleClaim] AS parent
  WHERE parent.[roleId] = child.[roleId]
    AND LEFT(child.[claimKey], LEN(parent.[claimKey]) + 1) = parent.[claimKey] + N'.'
);

DELETE child
FROM [AdGroupClaim] AS child
WHERE EXISTS (
  SELECT 1 FROM [AdGroupClaim] AS parent
  WHERE parent.[adGroupId] = child.[adGroupId]
    AND LEFT(child.[claimKey], LEN(parent.[claimKey]) + 1) = parent.[claimKey] + N'.'
);

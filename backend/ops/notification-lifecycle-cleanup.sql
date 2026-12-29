-- Direct messages use conversation read receipts and the Chat unread badge,
-- not the Updates notification feed. Remove legacy rows that had no lifecycle.
BEGIN;
DELETE FROM linkup.notifications
WHERE notification_type = 'direct_message';
COMMIT;

export const INBOX_SCHEMA_SQL = `
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'entitlement';
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS important BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS transactional BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS profile_id TEXT;
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS campaign_id TEXT;
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ;
UPDATE user_notifications SET category = 'system' WHERE type = 'feedback_update' AND category <> 'system';
ALTER TABLE user_notifications DROP CONSTRAINT IF EXISTS user_notifications_type_check;
ALTER TABLE user_notifications ADD CONSTRAINT user_notifications_type_check CHECK (type IN ('item_grant', 'feedback_update', 'inbox'));
ALTER TABLE user_notifications DROP CONSTRAINT IF EXISTS user_notifications_action_kind_check;
ALTER TABLE user_notifications ADD CONSTRAINT user_notifications_action_kind_check CHECK (action_kind IN ('inventory', 'feedback', 'inbox'));
ALTER TABLE user_notifications DROP CONSTRAINT IF EXISTS user_notifications_payload_kind_check;
ALTER TABLE user_notifications ADD CONSTRAINT user_notifications_payload_kind_check CHECK (payload_json->>'kind' = type AND
  ((type = 'item_grant' AND jsonb_typeof(payload_json->'items') = 'array') OR
   (type = 'feedback_update' AND jsonb_typeof(payload_json->'feedback_id') = 'string') OR
   (type = 'inbox' AND jsonb_typeof(payload_json->'ctas') = 'array')));
CREATE INDEX IF NOT EXISTS idx_inbox_campaign ON user_notifications(campaign_id) WHERE campaign_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbox_active ON user_notifications(user_id, category, updated_at DESC) WHERE archived_at IS NULL;
CREATE TABLE IF NOT EXISTS inbox_settings (
  id TEXT PRIMARY KEY CHECK (id = 'inbox'), enabled_at TIMESTAMPTZ NOT NULL
);
INSERT INTO inbox_settings(id, enabled_at) VALUES ('inbox', now()) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS inbox_preferences (
  user_id TEXT PRIMARY KEY REFERENCES user_accounts(id) ON DELETE CASCADE,
  system BOOLEAN NOT NULL DEFAULT TRUE, marketing BOOLEAN NOT NULL DEFAULT TRUE, important_only BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS inbox_reminders (
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL REFERENCES user_game_accounts(id) ON DELETE CASCADE,
  cycle TEXT NOT NULL, seen TEXT[] NOT NULL DEFAULT '{}', snoozed_until TIMESTAMPTZ,
  PRIMARY KEY(user_id, profile_id, cycle)
);
CREATE TABLE IF NOT EXISTS inbox_templates (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, content_json JSONB NOT NULL, published_content_json JSONB, published BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 1, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inbox_previews (
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, content_json JSONB NOT NULL, audience_json JSONB NOT NULL,
  recipients_json JSONB NOT NULL, excluded INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS inbox_campaigns (
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, content_json JSONB NOT NULL, audience_json JSONB NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL, test BOOLEAN NOT NULL, request_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'sending', 'completed', 'failed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(actor, request_id)
);
CREATE TABLE IF NOT EXISTS inbox_deliveries (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES inbox_campaigns(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE, profile_id TEXT,
  content_json JSONB NOT NULL, facts_json JSONB, eligibility_json JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'skipped', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  error TEXT, notification_id TEXT REFERENCES user_notifications(id) ON DELETE SET NULL,
  UNIQUE NULLS NOT DISTINCT (campaign_id, user_id, profile_id)
);
CREATE INDEX IF NOT EXISTS idx_inbox_deliveries_pending ON inbox_deliveries(next_attempt_at, campaign_id) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS inbox_clicks (
  notification_id TEXT NOT NULL REFERENCES user_notifications(id) ON DELETE CASCADE,
  cta_index INTEGER NOT NULL CHECK (cta_index BETWEEN 0 AND 2), first_at TIMESTAMPTZ NOT NULL, last_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(notification_id, cta_index)
);
CREATE TABLE IF NOT EXISTS inbox_conversions (
  reference_id TEXT PRIMARY KEY, notification_id TEXT NOT NULL REFERENCES user_notifications(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('renewal', 'upgrade')), created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox_profile_events (
  id BIGSERIAL PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES user_game_accounts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE, transaction_id BIGINT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'rights_change', before_json JSONB, after_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), processed_at TIMESTAMPTZ,
  UNIQUE(profile_id, transaction_id)
);
CREATE INDEX IF NOT EXISTS idx_inbox_events_pending ON inbox_profile_events(id) WHERE processed_at IS NULL;
CREATE OR REPLACE FUNCTION goofish_inbox_profile_event() RETURNS trigger LANGUAGE plpgsql AS $inbox$
BEGIN
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF ROW(OLD.record_json->>'permission', OLD.record_json->>'kind', OLD.record_json->>'expires_at', OLD.record_json->'temporary_permission')
    IS DISTINCT FROM ROW(NEW.record_json->>'permission', NEW.record_json->>'kind', NEW.record_json->>'expires_at', NEW.record_json->'temporary_permission') THEN
    INSERT INTO inbox_profile_events(profile_id, user_id, transaction_id, before_json, after_json)
      VALUES(NEW.id, NEW.user_id, txid_current(), OLD.record_json, NEW.record_json)
      ON CONFLICT(profile_id, transaction_id) DO UPDATE SET after_json = excluded.after_json;
  END IF;
  RETURN NEW;
END;
$inbox$;
DROP TRIGGER IF EXISTS goofish_inbox_profile_event_trigger ON user_game_accounts;
CREATE TRIGGER goofish_inbox_profile_event_trigger AFTER UPDATE OF record_json ON user_game_accounts
  FOR EACH ROW EXECUTE FUNCTION goofish_inbox_profile_event();
`

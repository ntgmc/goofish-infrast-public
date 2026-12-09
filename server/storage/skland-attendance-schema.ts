export const SKLAND_ATTENDANCE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS skland_attendance_settings (
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  profile_id TEXT REFERENCES user_game_accounts(id) ON DELETE SET NULL,
  enabled BOOLEAN NOT NULL DEFAULT false,
  requires_confirmation BOOLEAN NOT NULL DEFAULT false,
  pause_reason TEXT,
  issue_since TIMESTAMPTZ,
  service_paused_at TIMESTAMPTZ,
  last_request_at TIMESTAMPTZ,
  retry_after TIMESTAMPTZ,
  enabled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, uid)
);
CREATE TABLE IF NOT EXISTS skland_attendance_days (
  user_id TEXT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  day DATE NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','running','success','already','retrying','failed','missed','needs_action')),
  auto_attempts INTEGER NOT NULL DEFAULT 0 CHECK(auto_attempts BETWEEN 0 AND 4),
  first_failure_at TIMESTAMPTZ,
  attempted_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  retry_at TIMESTAMPTZ,
  error TEXT,
  awards_json JSONB,
  PRIMARY KEY(user_id, uid, day)
);
ALTER TABLE skland_attendance_settings ADD COLUMN IF NOT EXISTS scheduled_time TEXT CHECK (scheduled_time ~ '^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE skland_attendance_settings ADD COLUMN IF NOT EXISTS endfield_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE skland_attendance_settings ADD COLUMN IF NOT EXISTS endfield_enabled_at TIMESTAMPTZ;
ALTER TABLE skland_attendance_days ADD COLUMN IF NOT EXISTS game TEXT NOT NULL DEFAULT 'arknights' CHECK(game IN ('arknights','endfield'));
ALTER TABLE skland_attendance_days ADD COLUMN IF NOT EXISTS roles_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE skland_attendance_days ADD COLUMN IF NOT EXISTS diagnostic_json JSONB;
ALTER TABLE skland_attendance_days DROP CONSTRAINT IF EXISTS skland_attendance_days_state_check;
ALTER TABLE skland_attendance_days ADD CONSTRAINT skland_attendance_days_state_check CHECK(state IN ('pending','running','success','already','retrying','failed','missed','needs_action','skipped','unknown'));
ALTER TABLE skland_attendance_days DROP CONSTRAINT IF EXISTS skland_attendance_days_pkey;
ALTER TABLE skland_attendance_days ADD PRIMARY KEY(user_id,uid,day,game);
CREATE INDEX IF NOT EXISTS idx_skland_attendance_enabled ON skland_attendance_settings(user_id,uid) WHERE enabled;
CREATE INDEX IF NOT EXISTS idx_skland_attendance_history ON skland_attendance_days(user_id,uid,day DESC);
CREATE OR REPLACE FUNCTION invalidate_skland_attendance_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE skland_attendance_settings SET enabled=false,endfield_enabled=false,endfield_enabled_at=null,requires_confirmation=false,pause_reason='执行档案已删除，请重新开启。',updated_at=now() WHERE profile_id=OLD.id;
    RETURN OLD;
  END IF;
  IF OLD.record_json->'skland_binding'->>'uid' IS DISTINCT FROM NEW.record_json->'skland_binding'->>'uid'
     OR (coalesce(OLD.record_json->'skland_binding'->>'encrypted_cred','')<>'' AND coalesce(NEW.record_json->'skland_binding'->>'encrypted_cred','')='') THEN
    UPDATE skland_attendance_settings SET enabled=false,endfield_enabled=false,endfield_enabled_at=null,requires_confirmation=false,pause_reason='森空岛授权已清除，请重新开启。',updated_at=now() WHERE profile_id=OLD.id;
  ELSIF NEW.status<>'active' OR NEW.archived_at IS NOT NULL THEN
    UPDATE skland_attendance_settings SET requires_confirmation=true,pause_reason='执行档案不可用，恢复后请重新开启。',issue_since=coalesce(issue_since,now()),updated_at=now() WHERE profile_id=OLD.id AND enabled;
  ELSIF NEW.record_json->'skland_binding'->>'credential_status'='invalid' THEN
    UPDATE skland_attendance_settings SET pause_reason='森空岛授权已失效，请重新授权。',issue_since=coalesce(issue_since,now()),updated_at=now() WHERE profile_id=OLD.id AND enabled;
  ELSIF OLD.record_json->'skland_binding'->>'encrypted_cred' IS DISTINCT FROM NEW.record_json->'skland_binding'->>'encrypted_cred'
     OR OLD.record_json->'skland_binding'->>'credential_status' IS DISTINCT FROM NEW.record_json->'skland_binding'->>'credential_status' THEN
    UPDATE skland_attendance_settings SET pause_reason=NULL,issue_since=NULL,updated_at=now() WHERE profile_id=OLD.id AND enabled AND NOT requires_confirmation;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_game_accounts_attendance ON user_game_accounts;
CREATE TRIGGER user_game_accounts_attendance BEFORE UPDATE OR DELETE ON user_game_accounts FOR EACH ROW EXECUTE FUNCTION invalidate_skland_attendance_profile();
CREATE OR REPLACE FUNCTION invalidate_skland_attendance_license() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('frozen','revoked') THEN
    UPDATE skland_attendance_settings s SET requires_confirmation=true,pause_reason='维护卡授权不可用，恢复后请重新开启。',issue_since=coalesce(s.issue_since,now()),updated_at=now()
      FROM user_game_accounts p WHERE s.profile_id=p.id AND p.cdk_key=NEW.key AND s.enabled;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cdk_records_attendance ON cdk_records;
CREATE TRIGGER cdk_records_attendance AFTER UPDATE OF status ON cdk_records FOR EACH ROW EXECUTE FUNCTION invalidate_skland_attendance_license();
CREATE OR REPLACE FUNCTION invalidate_skland_attendance_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status<>'active' THEN
    UPDATE skland_attendance_settings SET requires_confirmation=true,pause_reason='账号不可用，恢复后请重新开启。',issue_since=coalesce(issue_since,now()),updated_at=now() WHERE user_id=OLD.id AND enabled;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_accounts_attendance ON user_accounts;
CREATE TRIGGER user_accounts_attendance AFTER UPDATE OF status ON user_accounts FOR EACH ROW EXECUTE FUNCTION invalidate_skland_attendance_account();
`;

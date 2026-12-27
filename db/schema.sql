CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  public_token TEXT NOT NULL UNIQUE,
  awb TEXT NOT NULL,
  tms_key_enc TEXT NOT NULL,
  brand TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  ndr_reason TEXT NOT NULL,
  ndr_attempted_at TIMESTAMPTZ,
  payment_mode TEXT,
  payment_state TEXT NOT NULL DEFAULT 'unknown',
  payment_link TEXT,
  payment_link_sent_at TIMESTAMPTZ,
  payment_confirmed_at TIMESTAMPTZ,
  payment_confirmation_source TEXT,
  payment_last_checked_at TIMESTAMPTZ,
  payment_next_check_at TIMESTAMPTZ,
  cod_amount INTEGER NOT NULL DEFAULT 0,
  address_line1 TEXT NOT NULL,
  address_city TEXT NOT NULL,
  address_pincode TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  outcome_action TEXT,
  pending JSONB,
  needs_ops BOOLEAN NOT NULL DEFAULT FALSE,
  takeover BOOLEAN NOT NULL DEFAULT FALSE,
  reminder_sent_at TIMESTAMPTZ,
  reminder_due_at TIMESTAMPTZ,
  handoff_due_at TIMESTAMPTZ,
  voice_called_at TIMESTAMPTZ,
  outcome_verified_at TIMESTAMPTZ,
  first_contacted_at TIMESTAMPTZ,
  last_message_at TIMESTAMPTZ,
  last_user_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS voice_called_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS payment_state TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS payment_link TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS payment_link_sent_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS payment_confirmed_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS payment_confirmation_source TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS payment_last_checked_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS payment_next_check_at TIMESTAMPTZ;

UPDATE conversations
SET payment_state = CASE
  WHEN UPPER(REGEXP_REPLACE(BTRIM(COALESCE(payment_mode, '')), '[[:space:]-]+', '_', 'g')) = 'COD' THEN 'cod'
  WHEN UPPER(REGEXP_REPLACE(BTRIM(COALESCE(payment_mode, '')), '[[:space:]-]+', '_', 'g')) = 'PREPAID' THEN 'prepaid'
  WHEN UPPER(REGEXP_REPLACE(BTRIM(COALESCE(payment_mode, '')), '[[:space:]-]+', '_', 'g')) = 'PREPAID_PENDING' THEN 'prepaid_pending'
  ELSE 'unknown'
END
WHERE payment_state IS NULL;

ALTER TABLE conversations ALTER COLUMN payment_state SET DEFAULT 'unknown';
ALTER TABLE conversations ALTER COLUMN payment_state SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations (status);
CREATE INDEX IF NOT EXISTS idx_conversations_payment_next_check
  ON conversations (payment_next_check_at)
  WHERE status = 'payment_pending';
CREATE INDEX IF NOT EXISTS idx_conversations_awb ON conversations (awb);
CREATE INDEX IF NOT EXISTS idx_conversations_awb_normalized
  ON conversations (UPPER(BTRIM(awb)));
CREATE INDEX IF NOT EXISTS idx_conversations_brand ON conversations (brand);
CREATE INDEX IF NOT EXISTS idx_conversations_created ON conversations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_reminder_due
  ON conversations (reminder_due_at)
  WHERE reminder_due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_handoff_due
  ON conversations (handoff_due_at)
  WHERE handoff_due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'chat',
  meta JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation
  ON messages (conversation_id, id);

CREATE TABLE IF NOT EXISTS timeline_events (
  id BIGSERIAL PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_timeline_conversation
  ON timeline_events (conversation_id, id);

CREATE TABLE IF NOT EXISTS write_intents (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  awb TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_status INTEGER,
  error_code TEXT,
  error_message TEXT,
  response JSONB,
  next_retry_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_write_intents_conversation
  ON write_intents (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_write_intents_due
  ON write_intents (state, next_retry_at);

CREATE TABLE IF NOT EXISTS brand_configs (
  brand TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  tone TEXT NOT NULL DEFAULT 'friendly',
  allowed_actions JSONB NOT NULL DEFAULT '["reattempt","address_update","prepaid","rto"]'::jsonb,
  languages JSONB NOT NULL DEFAULT '["en","hi","hinglish","ta"]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tms_rate_events (
  id BIGSERIAL PRIMARY KEY,
  key_hash TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tms_rate_events_key_at
  ON tms_rate_events (key_hash, at);

CREATE TABLE IF NOT EXISTS cost_entries (
  id BIGSERIAL PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  amount_inr NUMERIC(12, 4) NOT NULL DEFAULT 0,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cost_entries_conversation
  ON cost_entries (conversation_id);

CREATE TABLE IF NOT EXISTS whatsapp_threads (
  phone_e164 TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_threads_conversation
  ON whatsapp_threads (conversation_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS whatsapp_inbound_messages (
  message_sid TEXT PRIMARY KEY,
  phone_e164 TEXT NOT NULL,
  conversation_id TEXT REFERENCES conversations (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'processing',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_inbound_processing
  ON whatsapp_inbound_messages (status, created_at);

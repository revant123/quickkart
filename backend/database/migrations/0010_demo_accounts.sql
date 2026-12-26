-- 0010 demo accounts: ready-made customers, admins and riders for every store, used by
-- the "instant login" buttons (DEMO_LOGIN=true). The accounts themselves are created by
-- the create-demo-accounts job (src/services/demo.service.ts), not here, so stores
-- opened later get theirs too.
--
-- is_demo is a column, not an email pattern: nobody can register their way into being
-- a demo account, and instant login can never open a real person's account.
--
-- store_id says which store a demo account belongs to, whatever its role. For admins it
-- doesn't limit anything: every admin still manages every store.
--
-- Rollback (only if no code uses it): ALTER TABLE users DROP COLUMN IF EXISTS is_demo;

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_users_demo ON users (store_id, role) WHERE is_demo;

-- Track when an admin or superadmin last rotated their password for session revocation & audit visibility
ALTER TABLE "admin_credentials"
  ADD COLUMN IF NOT EXISTS "password_updated_at" TIMESTAMPTZ;

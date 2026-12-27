-- LINKUP profile photo storage metadata. Image bytes remain in the S3-compatible object store.
ALTER TABLE linkup.member_profiles
  ADD COLUMN IF NOT EXISTS profile_photo_key text,
  ADD COLUMN IF NOT EXISTS profile_photo_updated_at timestamptz;

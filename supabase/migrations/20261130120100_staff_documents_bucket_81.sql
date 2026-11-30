-- #81 P1: private Storage bucket for staff documents.
-- Runs only when the Supabase storage schema exists, so plain-PostgreSQL
-- replays skip it with a notice. Verifiable ONLY at live apply (no local
-- Supabase stack, tracker #3). Needs specific PM approval before live use.
--
-- No storage.objects policies are created on purpose: with RLS on
-- storage.objects and no policy for this bucket, anon and authenticated cannot
-- list, read or write it; only the backend's server-side service credential
-- (which bypasses RLS) can. Do not add policies for this bucket.
--
-- ROLLBACK: delete all objects through the Storage API first (SQL deletion of
-- storage.objects leaves orphaned files), then:
--   DELETE FROM storage.buckets WHERE id = 'staff-documents';
BEGIN;

DO $$
BEGIN
    IF to_regclass('storage.buckets') IS NULL THEN
        RAISE NOTICE 'storage schema not present; staff-documents bucket skipped.';
        RETURN;
    END IF;
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('staff-documents', 'staff-documents', false, 4194304,
            ARRAY['application/pdf', 'image/jpeg', 'image/png'])
    ON CONFLICT (id) DO UPDATE
        SET public = false,
            file_size_limit = 4194304,
            allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png'];
END $$;

COMMIT;

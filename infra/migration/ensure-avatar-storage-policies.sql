-- Synchronize Panda's four private avatar policies with the cloud contract.
-- Apply only to the intended self-hosted database, as postgres, after restore.
-- Running again verifies existing policies without broadening permissions.
DO $panda_avatar_storage$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage'
      AND c.relname = 'objects'
      AND c.relkind = 'r'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'storage.objects must exist with RLS enabled';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id = 'avatars' AND public = false
  ) THEN
    RAISE EXCEPTION 'Private avatars bucket is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'avatars_delete_own'
  ) THEN
    CREATE POLICY avatars_delete_own ON storage.objects AS PERMISSIVE
      FOR DELETE TO authenticated
      USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'avatars_insert_own'
  ) THEN
    CREATE POLICY avatars_insert_own ON storage.objects AS PERMISSIVE
      FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'avatars_read_authenticated'
  ) THEN
    CREATE POLICY avatars_read_authenticated ON storage.objects AS PERMISSIVE
      FOR SELECT TO authenticated
      USING (bucket_id = 'avatars');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'avatars_update_own'
  ) THEN
    CREATE POLICY avatars_update_own ON storage.objects AS PERMISSIVE
      FOR UPDATE TO authenticated
      USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
      )
      WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
      );
  END IF;

  -- Existing definitions must not be silently accepted when permissions drift.
  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('avatars_delete_own', 'DELETE', '((bucket_id = ''avatars''::text) AND ((storage.foldername(name))[1] = ( SELECT (auth.uid())::text AS uid)))', NULL::text),
      ('avatars_insert_own', 'INSERT', NULL::text, '((bucket_id = ''avatars''::text) AND ((storage.foldername(name))[1] = ( SELECT (auth.uid())::text AS uid)))'),
      ('avatars_read_authenticated', 'SELECT', '(bucket_id = ''avatars''::text)', NULL::text),
      ('avatars_update_own', 'UPDATE', '((bucket_id = ''avatars''::text) AND ((storage.foldername(name))[1] = ( SELECT (auth.uid())::text AS uid)))', '((bucket_id = ''avatars''::text) AND ((storage.foldername(name))[1] = ( SELECT (auth.uid())::text AS uid)))')
    ) AS expected(policyname, operation, using_condition, check_condition)
    LEFT JOIN pg_policies p
      ON p.schemaname = 'storage'
      AND p.tablename = 'objects'
      AND p.policyname = expected.policyname
    WHERE p.policyname IS NULL
      OR p.permissive IS DISTINCT FROM 'PERMISSIVE'
      OR p.roles IS DISTINCT FROM ARRAY['authenticated']::name[]
      OR p.cmd IS DISTINCT FROM expected.operation
      OR p.qual IS DISTINCT FROM expected.using_condition
      OR p.with_check IS DISTINCT FROM expected.check_condition
  ) THEN
    RAISE EXCEPTION 'Avatar Storage policies differ from the cloud contract';
  END IF;
END
$panda_avatar_storage$;

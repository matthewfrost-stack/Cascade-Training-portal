-- Course → matrix links: which Training Matrix column(s) each Booking Calendar
-- course counts for. Calendar sessions use `courses`; the matrix uses
-- `training_courses`, and many names differ ("Fire Marshal" / "Fire Marshall",
-- "Team Teach Level 2" = two matrix columns), so they are linked here.
-- Set in Admin → Setup → Courses ("Matrix course(s)"); used by the booking
-- list's expiry labels. A course with no links falls back to matching by name.
--
-- Pre-filled with the links agreed on 8 Dec 2026, and fixes the
-- "Safeguaring Adults" typo. Everyone logged in can read; only admins change.
-- Applied to both live (public) and dev. Safe to run more than once.
--
-- ROLLBACK (the booking list falls back to name matching):
--   DROP TABLE IF EXISTS public.course_matrix_links;
--   DROP TABLE IF EXISTS dev.course_matrix_links;

DO $$
DECLARE
  s text;
BEGIN
  FOREACH s IN ARRAY ARRAY['public', 'dev'] LOOP
    EXECUTE format($f$
      CREATE TABLE IF NOT EXISTS %1$I.course_matrix_links (
        course_id uuid NOT NULL REFERENCES %1$I.courses(id) ON DELETE CASCADE,
        training_course_id uuid NOT NULL REFERENCES %1$I.training_courses(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (course_id, training_course_id)
      )$f$, s);

    EXECUTE format('ALTER TABLE %I.course_matrix_links ENABLE ROW LEVEL SECURITY', s);
    EXECUTE format('DROP POLICY IF EXISTS "Logged-in users read course matrix links" ON %I.course_matrix_links', s);
    EXECUTE format('CREATE POLICY "Logged-in users read course matrix links" ON %I.course_matrix_links
                      FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL)', s);
    EXECUTE format('DROP POLICY IF EXISTS "Admins manage course matrix links" ON %I.course_matrix_links', s);
    EXECUTE format($p$CREATE POLICY "Admins manage course matrix links" ON %I.course_matrix_links
                      FOR ALL TO authenticated
                      USING (public.current_user_role_tier() = 'admin')
                      WITH CHECK (public.current_user_role_tier() = 'admin')$p$, s);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.course_matrix_links TO authenticated', s);
    EXECUTE format('GRANT ALL ON %I.course_matrix_links TO service_role', s);

    -- Agreed links (names compared with spacing/line breaks tidied and case ignored).
    EXECUTE format($f$
      INSERT INTO %1$I.course_matrix_links (course_id, training_course_id)
      SELECT c.id, t.id
      FROM (VALUES
        ('STAR', 'Manager and Lead Keyworker Star'),
        ('Team Teach Level 2', 'Team Teach Positive Behaviour Training Level 2'),
        ('Team Teach Level 2', 'Team Teach Intermediate Level 2'),
        -- Refresher renews Level 2 (only if done before it expires; otherwise the full course).
        ('Team Teach Refresher', 'Team Teach Positive Behaviour Training Level 2'),
        ('Team Teach Refresher', 'Team Teach Intermediate Level 2'),
        ('Team Teach Advanced', 'Team Teach Positive Behaviour Training Advanced Modules'),
        ('Team Teach Advanced', 'Team Teach Advanced Module - Ground Holds'),
        ('Team Teach Advanced', 'Team Teach Advanced Module - Weapons'),
        ('Norfolk Steps - Up & Advanced', 'Norfolk Steps - Up'),
        ('Norfolk Steps - Up & Advanced', 'Norfolk Steps - Advance'),
        ('Essential Autism', 'Accredited Essential Autism'),
        ('Fire Marshal', 'Fire Marshall'),
        ('Fire Marshall', 'Fire Marshall'),
        ('Safeguaring Adults', 'Safeguarding Adults Awareness'),
        ('Safeguarding Adults', 'Safeguarding Adults Awareness'),
        ('Medication Management', 'Medication Classroom'),
        ('Advance Medication and Audits', 'Advanced Medicines & Audit'),
        ('Advance Medication and Audits', 'Advanced Medicines & Audits'),
        ('Oral Health', 'Oral Hygiene')
      ) AS v(course_name, matrix_name)
      JOIN %1$I.courses c
        ON lower(trim(regexp_replace(c.name, '\s+', ' ', 'g'))) = lower(v.course_name)
      JOIN %1$I.training_courses t
        ON lower(trim(regexp_replace(t.name, '\s+', ' ', 'g'))) = lower(v.matrix_name)
      ON CONFLICT DO NOTHING$f$, s);

    -- Typo in the calendar course name.
    EXECUTE format($f$UPDATE %I.courses SET name = 'Safeguarding Adults' WHERE name = 'Safeguaring Adults'$f$, s);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- Check: each linked calendar course and its matrix column(s), live then dev.
-- Expect 11 calendar courses per schema (17 links: Team Teach Advanced 3;
-- Team Teach Level 2, Team Teach Refresher, Norfolk Steps Up & Advanced,
-- Advance Medication 2 each).
SELECT 'public' AS schema, c.name AS calendar_course, string_agg(regexp_replace(t.name, '\s+', ' ', 'g'), ' + ' ORDER BY t.name) AS matrix_columns
FROM public.course_matrix_links l JOIN public.courses c ON c.id = l.course_id JOIN public.training_courses t ON t.id = l.training_course_id
GROUP BY c.name
UNION ALL
SELECT 'dev', c.name, string_agg(regexp_replace(t.name, '\s+', ' ', 'g'), ' + ' ORDER BY t.name)
FROM dev.course_matrix_links l JOIN dev.courses c ON c.id = l.course_id JOIN dev.training_courses t ON t.id = l.training_course_id
GROUP BY c.name
ORDER BY 1, 2;

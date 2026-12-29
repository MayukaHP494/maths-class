-- =====================================================================
--  Class Portal — database schema for Supabase
--  Run this whole file once in Supabase → SQL Editor → New query → Run
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- Tables ----------------------------------------------------

create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  role        text not null check (role in ('tutor','parent','student')),
  full_name   text not null,
  username    text unique,
  created_at  timestamptz default now()
);

create table if not exists public.classes (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  syllabus           text,
  current_focus      text,
  next_session_date  date,
  next_session_plan  text,
  created_at         timestamptz default now()
);

create table if not exists public.students (
  id          uuid primary key default gen_random_uuid(),
  full_name   text not null,
  class_id    uuid references public.classes on delete set null,
  user_id     uuid unique references auth.users on delete set null,
  notes       text,
  created_at  timestamptz default now()
);

create table if not exists public.parent_students (
  parent_id   uuid references auth.users on delete cascade,
  student_id  uuid references public.students on delete cascade,
  primary key (parent_id, student_id)
);

create table if not exists public.lessons (
  id            uuid primary key default gen_random_uuid(),
  class_id      uuid not null references public.classes on delete cascade,
  position      int  not null default 0,
  unit          text,
  title         text not null,
  status        text not null default 'upcoming' check (status in ('done','in_progress','upcoming')),
  percent       int  not null default 0 check (percent between 0 and 100),
  created_at    timestamptz default now()
);

create table if not exists public.homeworks (
  id            uuid primary key default gen_random_uuid(),
  class_id      uuid not null references public.classes on delete cascade,
  lesson_id     uuid references public.lessons on delete set null,
  title         text not null,
  instructions  text,
  due_date      date,
  paper_path    text,
  published     boolean not null default true,
  created_at    timestamptz default now()
);

create table if not exists public.homework_questions (
  id           uuid primary key default gen_random_uuid(),
  homework_id  uuid not null references public.homeworks on delete cascade,
  position     int not null default 0,
  label        text not null,
  topic        text,
  max_marks    numeric not null default 1,
  question_text text
);
alter table public.homework_questions add column if not exists question_text text;
alter table public.classes add column if not exists start_date date;
alter table public.classes add column if not exists exam_date date;
alter table public.classes add column if not exists join_code text unique default upper(substr(md5(random()::text), 1, 6));
alter table public.students add column if not exists parent_code text unique default upper(substr(md5(random()::text), 1, 6));
alter table public.students add column if not exists is_test boolean not null default false;
alter table public.homeworks add column if not exists answers_path text;
alter table public.homeworks add column if not exists total_marks numeric;
alter table public.homeworks add column if not exists completed_offline boolean not null default false;

-- Answers + worked solutions live in their own table so students only
-- see them AFTER their homework has been marked.
create table if not exists public.question_schemes (
  question_id      uuid primary key references public.homework_questions on delete cascade,
  homework_id      uuid not null references public.homeworks on delete cascade,
  final_answer     text,
  worked_solution  text
);

create table if not exists public.submissions (
  id                  uuid primary key default gen_random_uuid(),
  homework_id         uuid not null references public.homeworks on delete cascade,
  student_id          uuid not null references public.students on delete cascade,
  file_paths          text[] not null default '{}',
  status              text not null default 'submitted'
                      check (status in ('submitted','marking','marked','reviewed','error')),
  total_score         numeric,
  total_max           numeric,
  overall_feedback    text,
  improvement_points  text[] default '{}',
  error_message       text,
  submitted_at        timestamptz default now(),
  marked_at           timestamptz,
  unique (homework_id, student_id)
);

create table if not exists public.question_results (
  submission_id  uuid references public.submissions on delete cascade,
  question_id    uuid references public.homework_questions on delete cascade,
  marks_awarded  numeric not null default 0,
  result         text not null check (result in ('correct','partial','incorrect','not_attempted')),
  comment        text,
  primary key (submission_id, question_id)
);

-- ---------- Helper functions (used by the security rules) -------------

create or replace function public.is_tutor() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'tutor');
$$;

-- Students the signed-in person may see: themselves (student login)
-- or their children (parent login).
create or replace function public.my_student_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from students where user_id = auth.uid()
  union
  select student_id from parent_students where parent_id = auth.uid();
$$;

create or replace function public.my_class_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct class_id from students
  where id in (select public.my_student_ids()) and class_id is not null;
$$;

-- ---------- Row Level Security ---------------------------------------

alter table public.profiles           enable row level security;
alter table public.classes            enable row level security;
alter table public.students           enable row level security;
alter table public.parent_students    enable row level security;
alter table public.lessons            enable row level security;
alter table public.homeworks          enable row level security;
alter table public.homework_questions enable row level security;
alter table public.question_schemes   enable row level security;
alter table public.submissions        enable row level security;
alter table public.question_results   enable row level security;

-- profiles
drop policy if exists "profiles read"  on public.profiles;
drop policy if exists "profiles tutor" on public.profiles;
create policy "profiles read"  on public.profiles for select using (id = auth.uid() or public.is_tutor());
create policy "profiles tutor" on public.profiles for all using (public.is_tutor()) with check (public.is_tutor());

-- classes
drop policy if exists "classes read"  on public.classes;
drop policy if exists "classes tutor" on public.classes;
create policy "classes read"  on public.classes for select using (public.is_tutor() or id in (select public.my_class_ids()));
create policy "classes tutor" on public.classes for all using (public.is_tutor()) with check (public.is_tutor());

-- students
drop policy if exists "students read"  on public.students;
drop policy if exists "students tutor" on public.students;
create policy "students read"  on public.students for select using (public.is_tutor() or id in (select public.my_student_ids()));
create policy "students tutor" on public.students for all using (public.is_tutor()) with check (public.is_tutor());

-- parent_students
drop policy if exists "links read"  on public.parent_students;
drop policy if exists "links tutor" on public.parent_students;
create policy "links read"  on public.parent_students for select using (public.is_tutor() or parent_id = auth.uid());
create policy "links tutor" on public.parent_students for all using (public.is_tutor()) with check (public.is_tutor());

-- lessons
drop policy if exists "lessons read"  on public.lessons;
drop policy if exists "lessons tutor" on public.lessons;
create policy "lessons read"  on public.lessons for select using (public.is_tutor() or class_id in (select public.my_class_ids()));
create policy "lessons tutor" on public.lessons for all using (public.is_tutor()) with check (public.is_tutor());

-- homeworks
drop policy if exists "hw read"  on public.homeworks;
drop policy if exists "hw tutor" on public.homeworks;
create policy "hw read"  on public.homeworks for select
  using (public.is_tutor() or (published and class_id in (select public.my_class_ids())));
create policy "hw tutor" on public.homeworks for all using (public.is_tutor()) with check (public.is_tutor());

-- homework_questions (labels / topics / marks only — no answers)
drop policy if exists "q read"  on public.homework_questions;
drop policy if exists "q tutor" on public.homework_questions;
create policy "q read"  on public.homework_questions for select
  using (public.is_tutor() or homework_id in (
    select id from public.homeworks where published and class_id in (select public.my_class_ids())));
create policy "q tutor" on public.homework_questions for all using (public.is_tutor()) with check (public.is_tutor());

-- question_schemes: visible only after that child's work is marked
drop policy if exists "scheme read"  on public.question_schemes;
drop policy if exists "scheme tutor" on public.question_schemes;
create policy "scheme read" on public.question_schemes for select
  using (public.is_tutor() or exists (
    select 1 from public.homeworks h
    where h.id = question_schemes.homework_id and h.published and h.completed_offline
      and h.class_id in (select public.my_class_ids())) or exists (
    select 1 from public.submissions s
    where s.homework_id = question_schemes.homework_id
      and s.student_id in (select public.my_student_ids())));
create policy "scheme tutor" on public.question_schemes for all using (public.is_tutor()) with check (public.is_tutor());

-- submissions
drop policy if exists "sub read"   on public.submissions;
drop policy if exists "sub insert" on public.submissions;
drop policy if exists "sub tutor"  on public.submissions;
create policy "sub read" on public.submissions for select
  using (public.is_tutor() or student_id in (select public.my_student_ids()));
create policy "sub insert" on public.submissions for insert
  with check (student_id in (select public.my_student_ids())
              and status = 'submitted' and total_score is null);
create policy "sub tutor" on public.submissions for all using (public.is_tutor()) with check (public.is_tutor());

-- question_results
drop policy if exists "res read"  on public.question_results;
drop policy if exists "res tutor" on public.question_results;
create policy "res read" on public.question_results for select
  using (public.is_tutor() or submission_id in (
    select id from public.submissions where student_id in (select public.my_student_ids())));
create policy "res tutor" on public.question_results for all using (public.is_tutor()) with check (public.is_tutor());


-- ---------- Access for the website (signed-in users) ----------------
-- Row Level Security above decides which rows each person can see.
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
grant execute on all functions in schema public to authenticated, service_role;

-- ---------- File storage ---------------------------------------------
-- papers/<homework_id>/<file>                 question papers (tutor uploads)
-- submissions/<student_id>/<homework_id>/<f>  students' answer scans

insert into storage.buckets (id, name, public)
values ('papers', 'papers', false), ('submissions', 'submissions', false), ('answers', 'answers', false)
on conflict (id) do nothing;

drop policy if exists "papers read"   on storage.objects;
drop policy if exists "papers tutor"  on storage.objects;
drop policy if exists "subs read"     on storage.objects;
drop policy if exists "subs upload"   on storage.objects;
drop policy if exists "subs tutor"    on storage.objects;

create policy "papers read" on storage.objects for select to authenticated
  using (bucket_id = 'papers' and (public.is_tutor() or (storage.foldername(name))[1] in (
    select id::text from public.homeworks where published and class_id in (select public.my_class_ids()))));
create policy "papers tutor" on storage.objects for all to authenticated
  using (bucket_id = 'papers' and public.is_tutor())
  with check (bucket_id = 'papers' and public.is_tutor());

create policy "subs read" on storage.objects for select to authenticated
  using (bucket_id = 'submissions' and (public.is_tutor() or (storage.foldername(name))[1] in (
    select id::text from public.students where id in (select public.my_student_ids()))));
create policy "subs upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'submissions' and (storage.foldername(name))[1] in (
    select id::text from public.students where id in (select public.my_student_ids())));
create policy "subs tutor" on storage.objects for all to authenticated
  using (bucket_id = 'submissions' and public.is_tutor())
  with check (bucket_id = 'submissions' and public.is_tutor());

-- answers/<homework_id>/<file>: marking-scheme PDFs, unlocked once the student hands in
drop policy if exists "answers read"  on storage.objects;
drop policy if exists "answers tutor" on storage.objects;
create policy "answers read" on storage.objects for select to authenticated
  using (bucket_id = 'answers' and (public.is_tutor()
    or (storage.foldername(name))[1] in (select homework_id::text from public.submissions where student_id in (select public.my_student_ids()))
    or (storage.foldername(name))[1] in (select id::text from public.homeworks where published and completed_offline and class_id in (select public.my_class_ids()))));
create policy "answers tutor" on storage.objects for all to authenticated
  using (bucket_id = 'answers' and public.is_tutor())
  with check (bucket_id = 'answers' and public.is_tutor());

-- Online status: each signed-in student/parent page calls touch_last_seen() about once a minute
alter table public.profiles add column if not exists last_seen timestamptz;
create or replace function public.touch_last_seen(offline boolean default false) returns void
language sql volatile security definer set search_path = public as $$
  update profiles set last_seen = case when offline then now() - interval '3 minutes' else now() end where id = auth.uid();
$$;
grant execute on function public.touch_last_seen(boolean) to authenticated;

-- Tutor messages + extra practice papers shown in "Things to improve"
create table if not exists public.student_notes (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  message text,
  file_path text,
  file_name text,
  created_at timestamptz not null default now()
);
alter table public.student_notes enable row level security;
grant select, insert, update, delete on public.student_notes to authenticated;
drop policy if exists "notes read" on public.student_notes;
drop policy if exists "notes tutor" on public.student_notes;
create policy "notes read" on public.student_notes for select using (public.is_tutor() or student_id in (select public.my_student_ids()));
create policy "notes tutor" on public.student_notes for all using (public.is_tutor()) with check (public.is_tutor());
insert into storage.buckets (id, name, public) values ('extras', 'extras', false) on conflict (id) do nothing;
drop policy if exists "extras read" on storage.objects;
drop policy if exists "extras tutor" on storage.objects;
create policy "extras read" on storage.objects for select to authenticated
  using (bucket_id = 'extras' and (public.is_tutor() or (storage.foldername(name))[1] in (select id::text from public.my_student_ids() as id)));
create policy "extras tutor" on storage.objects for all to authenticated
  using (bucket_id = 'extras' and public.is_tutor()) with check (bucket_id = 'extras' and public.is_tutor());

-- A/L classes and paper marks (Combined Maths, Physics, Chemistry)
alter table public.classes add column if not exists level text;
create table if not exists public.paper_marks (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  subject text not null check (subject in ('cm','phys','chem')),
  kind text not null check (kind in ('past','model')),
  title text not null,
  taken_on date,
  total numeric, total_max numeric default 100,
  mcq numeric, essay numeric,
  created_at timestamptz not null default now()
);
alter table public.paper_marks enable row level security;
grant select, insert, update, delete on public.paper_marks to authenticated;
drop policy if exists "marks read" on public.paper_marks;
drop policy if exists "marks write" on public.paper_marks;
create policy "marks read" on public.paper_marks for select using (public.is_tutor() or student_id in (select public.my_student_ids()));
create policy "marks write" on public.paper_marks for all
  using (public.is_tutor() or student_id in (select id from public.students where user_id = auth.uid()))
  with check (public.is_tutor() or student_id in (select id from public.students where user_id = auth.uid()));

-- Combined Maths: Pure (Paper I) and Applied (Paper II) marks
alter table public.paper_marks add column if not exists pure numeric;
alter table public.paper_marks add column if not exists applied numeric;

-- A/L past-paper essay question practice (e.g. Combined Maths Q11-17, 2000-2025)
create table if not exists public.question_practice (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  subject text not null, paper text not null, question int not null, year int not null,
  created_at timestamptz not null default now(),
  unique (student_id, subject, paper, question, year)
);
alter table public.question_practice enable row level security;
grant select, insert, update, delete on public.question_practice to authenticated;
drop policy if exists "practice read" on public.question_practice;
drop policy if exists "practice write" on public.question_practice;
create policy "practice read" on public.question_practice for select using (public.is_tutor() or student_id in (select public.my_student_ids()));
create policy "practice write" on public.question_practice for all
  using (public.is_tutor() or student_id in (select id from public.students where user_id = auth.uid()))
  with check (public.is_tutor() or student_id in (select id from public.students where user_id = auth.uid()));

-- A/L daily target: hours studied (one row per ticked hour)
create table if not exists public.study_hours (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  day date not null, hour int not null check (hour between 0 and 23),
  created_at timestamptz not null default now(),
  unique (student_id, day, hour)
);
alter table public.study_hours enable row level security;
grant select, insert, update, delete on public.study_hours to authenticated;
drop policy if exists "study read" on public.study_hours;
drop policy if exists "study write" on public.study_hours;
create policy "study read" on public.study_hours for select using (public.is_tutor() or student_id in (select public.my_student_ids()));
create policy "study write" on public.study_hours for all
  using (public.is_tutor() or student_id in (select id from public.students where user_id = auth.uid()))
  with check (public.is_tutor() or student_id in (select id from public.students where user_id = auth.uid()));

-- Small key/value settings used by edge functions (e.g. remembered Telegram chat id)
create table if not exists public.app_settings (key text primary key, value text, updated_at timestamptz not null default now());
alter table public.app_settings enable row level security;
drop policy if exists "settings tutor" on public.app_settings;
create policy "settings tutor" on public.app_settings for all using (public.is_tutor()) with check (public.is_tutor());

-- Daily target: subject studied in each hour (cm / phys / chem)
alter table public.study_hours add column if not exists subject text;

-- Tutor-chosen lesson for the next session ('custom' = typed topic in current_focus)
alter table public.classes add column if not exists next_lesson_id text;

-- Tutor-set deadlines for finishing all past-paper years of one tracker row
create table if not exists public.practice_deadlines (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  subject text not null, paper text not null, question int not null, due_date date not null,
  created_at timestamptz not null default now(),
  unique (student_id, subject, paper, question)
);
alter table public.practice_deadlines enable row level security;
grant select, insert, update, delete on public.practice_deadlines to authenticated;
drop policy if exists "deadlines read" on public.practice_deadlines;
drop policy if exists "deadlines tutor" on public.practice_deadlines;
create policy "deadlines read" on public.practice_deadlines for select using (public.is_tutor() or student_id in (select public.my_student_ids()));
create policy "deadlines tutor" on public.practice_deadlines for all using (public.is_tutor()) with check (public.is_tutor());

-- Target shows in the student's To do only from this date
alter table public.practice_deadlines add column if not exists start_date date;

-- Must-do years picked by the tutor (null = all 26); end date optional
alter table public.practice_deadlines add column if not exists years int[];
alter table public.practice_deadlines alter column due_date drop not null;

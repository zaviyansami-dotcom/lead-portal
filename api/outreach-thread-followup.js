-- Supabase SQL Editor me ek baar run karein.
create table if not exists public.outreach_thread_followups (
  id uuid primary key default gen_random_uuid(),
  sender_email text not null,
  domain text not null,            -- thread ki key (site domain)
  recipient_email text,
  subject text,
  last_message_id text,            -- meri last email ka Message-ID
  last_my_at timestamptz,          -- meri last reply ki date
  status text not null default 'sending',  -- sending | sent | skipped
  error_msg text,
  body text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (sender_email, domain)    -- ek thread ko sirf ek hi follow-up
);

alter table public.outreach_thread_followups enable row level security;
-- Backend service-role key use karta hai, is liye policy ki zaroorat nahi.

-- ============================================================
-- VEKTORA FINANCE — Tabel app_settings untuk konfigurasi integrasi
-- (mis. WhereIsIt Income API URL & API Key).
-- Jalankan di Supabase SQL Editor bila database sudah dibuat sebelumnya.
-- ============================================================

create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.app_settings enable row level security;

-- Hanya admin & management yang boleh membaca/menulis lewat server session
-- (saat SUPABASE_SECRET_KEY tidak diset); role lain & anon ditolak.
-- API Key mentah tidak pernah dikirim ke browser oleh API route Next.js.
do $$ begin
  create policy "app_settings_admin_mgmt_read" on public.app_settings
    for select using (public.current_user_role() in ('admin', 'management'));
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "app_settings_admin_mgmt_insert" on public.app_settings
    for insert with check (public.current_user_role() in ('admin', 'management'));
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "app_settings_admin_mgmt_update" on public.app_settings
    for update using (public.current_user_role() in ('admin', 'management'));
exception when duplicate_object then null; end $$;

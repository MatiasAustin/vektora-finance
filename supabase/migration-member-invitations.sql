-- ============================================================
-- VEKTORA FINANCE — Tabel member_invitations (undangan email asli tim)
-- Menyimpan hash token undangan sekali pakai (masa berlaku 7 hari).
-- Aman dijalankan ulang (idempotent).
-- ============================================================

create table if not exists public.member_invitations (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references public.profiles(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete set null,
  member_name text not null,
  invited_email text not null,
  previous_email text,
  token_hash text not null unique,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'expired', 'revoked')),
  expires_at timestamptz not null,
  sent_at timestamptz not null default now(),
  accepted_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_member_inv_profile on public.member_invitations (profile_id, status);
create index if not exists idx_member_inv_employee on public.member_invitations (employee_id, status);

alter table public.member_invitations enable row level security;

drop policy if exists "admin read member_invitations" on public.member_invitations;
create policy "admin read member_invitations" on public.member_invitations
  for select using (public.current_user_role() = 'admin');

drop policy if exists "admin write member_invitations" on public.member_invitations;
create policy "admin write member_invitations" on public.member_invitations
  for all using (public.current_user_role() = 'admin');

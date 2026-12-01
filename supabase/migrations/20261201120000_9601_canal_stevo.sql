-- manifest: o WhatsApp por QR hospedado na Stevo entra no seam de canais como provedor `stevo` — a sessão guarda o id da instância (o sessionRef), uma instância ativa por conexão, e o arquivo do webhook aceita o provedor. A conversa continua `whatsapp`.
--
-- ─── O que entra ───────────────────────────────────────────────────────────
--
--   1. `channel_sessions.stevo_instance_id`: o uuid da instância na Stevo. É o
--      `sessionRef` deste canal e a chave por onde a entrada única da instalação
--      acha a sessão de cada evento do webhook de conta.
--   2. `'stevo'` em `channel_sessions_provider_check` e o ramo dele em
--      `channel_sessions_provider_ref_check` (exige `stevo_instance_id`).
--   3. `'stevo'` em `webhook_events_log_provider_check`: sem ele o corpo cru de
--      cada evento não seria arquivado, e o arquivo é a caixa de entrada durável.
--   4. Índice único da instância ativa: duas conexões ativas na MESMA instância
--      entregariam a conversa de um cliente na caixa de entrada de outro.
--
-- ─── O que NÃO entra ───────────────────────────────────────────────────────
--
-- `conversations_channel_check` não muda: a conversa é `whatsapp`, a mesma do
-- canal por QR e do oficial. A credencial também não mora aqui: a chave de
-- conta (`STEVO_API_KEY`) é da instalação e o segredo do webhook de conta vai
-- para `platform_config`, cifrado.
--
-- ─── Reaplicação ───────────────────────────────────────────────────────────
--
-- `add column if not exists`; cada constraint trocada dentro de um bloco `do`
-- (drop + add juntos: se o add falhar, a anterior continua de pé);
-- `create index if not exists`.

alter table public.channel_sessions
  add column if not exists stevo_instance_id text;

do $$
begin
  if to_regclass('public.channel_sessions') is not null then
    comment on column public.channel_sessions.stevo_instance_id is
      'Id (uuid) da instância na Stevo. É o sessionRef deste canal e a chave da entrada do webhook de conta.';
  end if;
end
$$;

do $$
begin
  alter table public.channel_sessions drop constraint if exists channel_sessions_provider_check;
  alter table public.channel_sessions add constraint channel_sessions_provider_check
    check (provider = any (array['waha'::text, 'meta_cloud'::text, 'zernio'::text,
                                 'wacalls'::text, 'zernio_social'::text, 'datafy'::text,
                                 'telegram'::text, 'webchat'::text, 'stevo'::text]));

  alter table public.channel_sessions drop constraint if exists channel_sessions_provider_ref_check;
  alter table public.channel_sessions add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha'       and waha_session_name    is not null) or
    (provider = 'meta_cloud' and meta_phone_number_id is not null) or
    (provider in ('zernio', 'zernio_social') and zernio_account_id is not null) or
    (provider = 'wacalls'    and wacalls_session_id    is not null) or
    (provider = 'datafy'     and datafy_phone_number_id is not null) or
    (provider = 'telegram'   and telegram_bot_id      is not null) or
    (provider = 'webchat'    and webchat_public_key   is not null) or
    (provider = 'stevo'      and stevo_instance_id    is not null)
  );
end
$$;

do $$
begin
  alter table public.webhook_events_log drop constraint if exists webhook_events_log_provider_check;
  alter table public.webhook_events_log add constraint webhook_events_log_provider_check
    check (provider in (
      'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy',
      'stripe', 'asaas', 'efi', 'telegram', 'stevo'
    ));
end
$$;

create unique index if not exists channel_sessions_stevo_instance_id_ativa_unique
  on public.channel_sessions (stevo_instance_id)
  where archived_at is null and stevo_instance_id is not null;

notify pgrst, 'reload schema';

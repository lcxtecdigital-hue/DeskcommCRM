-- manifest: conexão Stevo por instância (ID + servidor + API key do painel) — a sessão guarda o servidor SM v2 e a API key da instância cifrada, e o webhook nativo entra pela rota por token. Não depende da chave de conta.
--
-- `stevo_server_url`: origem https do servidor da instância (ex.:
-- https://sm-urso.stevo.chat). Nula nas conexões feitas pela chave de conta.
--
-- `stevo_instance_token_encrypted`: a API key da instância, cifrada por
-- `fn_encrypt_oauth` (via `lib/webhooks/secrets.ts`), como o token do robô.
-- Nunca volta para a tela nem para o log.
--
-- Reaplicável: `add column if not exists` e comentários dentro de `to_regclass`.

alter table public.channel_sessions
  add column if not exists stevo_server_url text,
  add column if not exists stevo_instance_token_encrypted bytea;

do $$
begin
  if to_regclass('public.channel_sessions') is not null then
    comment on column public.channel_sessions.stevo_server_url is
      'Servidor SM v2 da instância Stevo (origem https). Nulo na conexão pela chave de conta.';
    comment on column public.channel_sessions.stevo_instance_token_encrypted is
      'API key da instância Stevo, cifrada por fn_encrypt_oauth. Nunca volta para a tela nem para o log.';
  end if;
end
$$;

notify pgrst, 'reload schema';

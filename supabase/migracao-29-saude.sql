-- Migração 29: saúde do sistema
-- 1) O agendador (pg_cron) guarda uma linha por execução e nunca apaga: a cada 30 s isso já era 85% do banco.
--    No limite do plano (500 MB) o banco vira "somente leitura" e nenhum pedido entra. Limpa agora e todo dia.
truncate cron.job_run_details;
select cron.schedule('limpeza-diaria', '20 7 * * *', $job$
  delete from cron.job_run_details where end_time < now() - interval '2 days';
  delete from public.integracao_log where em < now() - interval '90 days';
  delete from public.erros_app where em < now() - interval '30 days';
$job$);

-- 2) Erros que acontecem na tela do painel (sem dados de cliente), para achar a causa depois
create table if not exists erros_app (
  id bigserial primary key, em timestamptz not null default now(),
  onde text, mensagem text, aparelho text
);
create index if not exists erros_app_em on erros_app (em desc);
alter table erros_app enable row level security;
drop policy if exists erros_app_admin on erros_app;
create policy erros_app_admin on erros_app for all to authenticated using (is_admin()) with check (is_admin());
revoke all on erros_app from anon;
grant select, insert on erros_app to authenticated;
grant usage on sequence erros_app_id_seq to authenticated;
grant all on erros_app to service_role;

-- 3) As chamadas do banco para as funções desistiam em 5 s; religar o WhatsApp ou repetir no app leva mais que isso
do $$
declare f text; d text;
begin
  foreach f in array array['avisar_whatsapp', 'avisar_avaliacao', 'avisar_integracao'] loop
    select pg_get_functiondef(('public.' || f || '()')::regprocedure) into d;
    if d not like '%timeout_milliseconds%' then
      d := regexp_replace(d, '(perform net\.http_post\(\s*)', E'\\1timeout_milliseconds := 25000,\n      ');
      execute d;
    end if;
  end loop;
end $$;
select cron.schedule('integracoes-sync', '30 seconds', $job$
  select net.http_post(
    timeout_milliseconds := 25000,
    url := c.url_integracoes,
    body := jsonb_build_object('acao', 'sincronizar', 'segredo', c.segredo),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || coalesce(c.chave_anon, ''), 'apikey', coalesce(c.chave_anon, ''))
  )
  from config_privada c
  where c.id = 1 and c.url_integracoes is not null and exists (select 1 from integracoes where ativo)
$job$);

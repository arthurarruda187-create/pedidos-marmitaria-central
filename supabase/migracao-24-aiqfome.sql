-- Migração 24: integração com o aiqfome (API Open Delivery do aiqfome, login pelo ID Magalu).
-- A loja autoriza uma vez pelo painel; guardamos o refresh token e renovamos o acesso sozinhos.
alter table integracoes add column if not exists refresh_token text;

update integracoes set base_url = 'https://plataforma.aiqfome.com/api/od'
 where plataforma = 'aiqfome' and (base_url is null or base_url = '');

-- pedido do aiqfome que entrou pela integração: o sistema avisa o aiqfome sozinho (não precisa dar baixa)
create or replace function pedido_baixa_manual(p pedidos) returns boolean language sql immutable as $$
  select p.canal in ('ifood', 'aiqfome', 'keeta', '99food') and p.codigo_entrega is null
     and not (p.canal = 'ifood' and p.api_pedido_id is not null and p.precisa_codigo_app)
     and not (p.canal = 'aiqfome' and p.api_pedido_id is not null)
$$;

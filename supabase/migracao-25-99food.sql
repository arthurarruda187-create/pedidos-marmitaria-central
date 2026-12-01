-- Migração 25: 99Food pelo padrão Open Delivery (busca de pedidos a cada 30 s).
update integracoes set base_url = 'https://openapi.99food.com/v4/opendelivery'
 where plataforma = '99food' and (base_url is null or base_url = '');

-- pedidos do aiqfome e da 99Food que entraram pela integração: o sistema avisa o app sozinho
create or replace function pedido_baixa_manual(p pedidos) returns boolean language sql immutable as $$
  select p.canal in ('ifood', 'aiqfome', 'keeta', '99food') and p.codigo_entrega is null
     and not (p.canal = 'ifood' and p.api_pedido_id is not null and p.precisa_codigo_app)
     and not (p.canal in ('aiqfome', '99food') and p.api_pedido_id is not null)
$$;

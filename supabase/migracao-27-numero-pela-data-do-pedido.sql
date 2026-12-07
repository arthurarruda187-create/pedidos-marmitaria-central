-- Migração 27:
--  1) o 99Food (e outros apps) recomeçam o número do pedido todo dia, então o número do app pode repetir:
--     tira a trava de "número do app único" (o id interno do app, api_pedido_id, continua único).
--  2) o número do pedido do dia usa a data do próprio pedido (pedido recuperado de outro dia pega o número daquele dia).
drop index if exists pedidos_externo_unico;
create index if not exists pedidos_externo_idx on pedidos (canal, id_externo);

create or replace function numerar_pedido_do_dia() returns trigger
language plpgsql security definer set search_path = public as $$
declare d date := (coalesce(new.criado_em, now()) at time zone 'America/Sao_Paulo')::date; n int;
begin
  insert into pedido_contador (dia, ultimo) values (d, 1)
    on conflict (dia) do update set ultimo = pedido_contador.ultimo + 1
    returning ultimo into n;
  new.numero := n;
  return new;
end $$;

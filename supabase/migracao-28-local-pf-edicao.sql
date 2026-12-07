-- Migração 28: comer no local, prato feito só do balcão, "não pagou ainda" e edição de pedidos do balcão.

-- 1) tipo de pedido "local" (cliente come na loja, lançado no balcão)
alter table pedidos drop constraint if exists pedidos_tipo_check;
alter table pedidos add constraint pedidos_tipo_check check (tipo in ('entrega','retirada','mesa','local'));

-- 2) produto que só aparece no balcão (ex.: prato feito para comer no local) — não aparece no cardápio online
alter table produtos add column if not exists so_local boolean not null default false;

-- 3) quando o pedido foi editado pela última vez (balcão)
alter table pedidos add column if not exists editado_em timestamptz;

-- 4) prato feito em todos os dias do cardápio (preço a definir no painel → Cardápio)
do $$
declare cat uuid;
begin
  if not exists (select 1 from produtos where so_local and nome ilike 'prato feito%') then
    select id into cat from categorias where nome ilike 'prato feito%' limit 1;
    if cat is null then
      insert into categorias (nome, ordem) values ('Prato feito (comer no local)', 999) returning id into cat;
    end if;
    insert into produtos (categoria_id, nome, descricao, preco, ativo, so_local, dias_semana)
    values (cat, 'Prato feito', 'Para comer no local', 0, true, true, null);
  end if;
end $$;

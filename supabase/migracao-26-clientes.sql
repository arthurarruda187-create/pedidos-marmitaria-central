-- Migração 26: cadastro de clientes (para importar a lista do sistema antigo).
-- Os clientes também continuam aparecendo pelos pedidos; esta tabela completa com quem ainda não pediu no sistema novo.
create table if not exists clientes (
  id               bigserial primary key,
  chave            text not null unique,          -- telefone (só números) ou "nome:<nome em minúsculas>" quando não tem telefone
  telefone         text,
  nome             text not null,
  endereco         text,                          -- rua, número e complemento do endereço mais usado
  bairro           text,
  cidade           text,
  enderecos        jsonb not null default '[]',   -- todos os endereços que vieram da planilha
  pedidos_antes    int not null default 0,        -- pedidos feitos no sistema antigo
  gasto_antes      numeric(10,2) not null default 0,
  ultima_compra_antes date,
  obs              text,
  origem           text not null default 'importado',
  criado_em        timestamptz not null default now()
);
alter table clientes enable row level security;
drop policy if exists clientes_admin on clientes;
create policy clientes_admin on clientes for all to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on clientes to authenticated;
grant usage, select on sequence clientes_id_seq to authenticated;

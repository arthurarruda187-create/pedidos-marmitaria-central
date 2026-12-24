-- Migração 30: a tabela de clientes especiais (migração 17) foi criada sem liberar o acesso para o painel logado.
-- A tela "Fiado e especiais" ficava vazia e o aviso de fiado não aparecia ao lançar pedido.
-- Continua valendo a regra da tabela: só a loja (is_admin) enxerga; o público não tem acesso.
grant select, insert, update, delete on table public.clientes_especiais to authenticated;

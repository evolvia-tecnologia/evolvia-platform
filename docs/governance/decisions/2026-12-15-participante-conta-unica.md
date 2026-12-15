# Área do participante: conta única e seleção de eventos

Decisão do Founder em 15/12/2026, correção urgente da jornada existente (G3, sem novo critério).

- A entrada comum é /participante, com e-mail e senha; a lista de eventos vem de /participant/me.
- As antigas rotas por evento e por fila redirecionam para Meus eventos. A abertura de inscrição usa a sessão emitida por /participant/events/:slug/sessions, com autorização existente no servidor.
- Agenda e fila reutilizam o token opaco da inscrição selecionada, sem código ou documento repetido. A sessão de evento permanece separada da autenticação da conta e não é persistida no navegador.
- Inscrições legadas sem vínculo comprovado seguem recuperação excepcional, recolhida e não exigida para eventos já vinculados. Preserva EVO-016: documento não autentica a conta; não se concede vínculo por simples coincidência de e-mail, em especial compras por terceiros e grupos.
- Não alterar pagamentos, ficha de inscrição, recuperação histórica, schema ou controles de autorização. Não creditar aceite humano, homologação ou CI sem evidências.
- Rollback: reverter o commit isolado; não há migration nem mudança de dados.

# Moderação administrativa com estado próprio, independente de `Event.status`

- **Data:** 12/12/2026
- **Decisão:** do fundador, aprovada expressamente na #691 (alternativa C de três apresentadas)
- **PR:** #691 · **Implementação:** branch `claude/master-moderacao`
- **Correção de concorrência preservada:** commit `799d6ebf`

## Decisão

`Event.status` representa **exclusivamente** o ciclo de vida operacional do evento, conduzido pelo organizador. A moderação administrativa da Área Master é **camada transversal**, com estado próprio, políticas próprias, permissões próprias e trilha de auditoria própria, e **não escreve `Event.status`** — nem para barrar, nem para restaurar.

`Event.status` não pode ser usado como mecanismo indireto de moderação.

## Por que

O desenho anterior gravava `Event.status = 'SUSPENDED'` na suspensão e guardava uma fotografia do valor antigo para devolvê-la na liberação. Era atalho caro, e o custo foi medido, não estimado: **48 comparações de `Event.status` com `PUBLISHED` em 22 arquivos** de `apps/api/src`. A suspensão disparava todas de uma vez.

Lidas uma a uma, as consequências:

| ponto | efeito da suspensão no desenho anterior |
|---|---|
| `registration-refund.service.ts:824` | **reembolso recusado** — a operação que a suspensão por fraude deveria habilitar |
| `participant-area.service.ts:47` | `UnauthorizedException` para quem já pagou |
| `registration-order-checkout.service.ts` (`create` e `getStatus`) | cobrança existente ilegível |
| `asaas-checkout.service.ts:311` | idem, no provedor |
| `registration-terms-document.service.ts:111` | termo aceito indisponível |
| `participant-dashboard.service.ts:49,118,165,206` | evento fora do painel do inscrito |
| `check-in.service.ts:35,111,141` | consultas de check-in filtravam `PUBLISHED` |
| `event-publication-public.service.ts:132,194` | evento fora da listagem e do sitemap |

E o cabeçalho de `platform-moderation-policy.ts` já dizia, desde 14/11, que a moderação precisava viver em tabela aditiva separada **"e não um valor novo no `status` do evento"**. A escrita de `'SUSPENDED'` contrariava o princípio declarado do próprio módulo.

## O que a suspensão administrativa passa a fazer

A restrição vem só de `podeOperar`, nos pontos nomeados em `PONTOS_DE_CONSUMO`:

| operação | estado que barra | onde é consultada |
|---|---|---|
| `divulgacao_publica` | SUSPENSO, REMOVIDO | `event-publication/event-publication-public.service.ts` |
| `listagem_publica` | REMOVIDO | `event-publication/event-publication-public.service.ts` |
| `nova_inscricao` | SUSPENSO, REMOVIDO | `registration-reservations.service.ts` |
| `novo_pagamento` | SUSPENSO, REMOVIDO | `registration-order-checkout.service.ts` |
| `acesso_operacional` | SUSPENSO, REMOVIDO | `event-desk.service.ts` |
| `leitura_administrativa` | nenhum | é por onde o problema é investigado |
| `historico_e_auditoria` | nenhum | prova não se apaga por moderação |

E o que ela **preserva**, por não mexer no status: reembolso legítimo, área do participante, leitura de cobrança em andamento, comprovante e termo aceito, painel do inscrito, dados, histórico e trilha. Remoção exige **segunda aprovação de outra pessoa**, imposta pela política e por `CHECK` no banco; restauração exige **estado anterior explícito** — ausente, nulo ou `REMOVIDO` recusa, porque restaurar sem saber de onde o evento veio seria adivinhar se ele voltava barrado ou liberado.

## O preço, dito por inteiro

**Desapareceu a rede de segurança.** Antes, um ponto de consumo sem guarda ainda era barrado de raspão porque o evento saía de `PUBLISHED`. Agora, ponto sem guarda é **ponto liberado**.

A mitigação é teste, não promessa: `PONTOS_DE_CONSUMO` ganhou os campos `ligado` e `arquivos`, e há caso que exige, para toda operação que algum estado barra, que ela esteja ligada, que os arquivos existam e que pelo menos um deles realmente a consulte. Operação nova que precise ser barrada tem de ganhar guarda no mesmo commit, ou a suíte reprova.

## O que saiu do código e do esquema

- a escrita `tx.event.updateMany` em `aplicarPlano`, e o `event` do `ClienteTransacional` — um cliente que não expõe a tabela não pode escrevê-la por descuido;
- `Veredito.statusDoEventoNovo` e `Veredito.statusOriginalNovo`;
- a constante `STATUS_SUSPENSO_PELA_PLATAFORMA`;
- a coluna `originalEventStatus` e as duas `CHECK` que a amarravam ao estado (`fotografia_obrigatoria`, `ativo_sem_fotografia`);
- `eventStatusAfter` da trilha — não existe depois diferente do antes, e um campo assim só poderia mentir. `eventStatusBefore` passou a `eventStatusObserved`: o ponto do ciclo de vida em que o evento estava quando foi moderado;
- a regra do status terminal (`STATUS_TERMINAIS`, `statusTerminal`, `statusPreservadoPorSerTerminal`). Ela existia para que suspender um evento `FINISHED` não o descrevesse como suspenso durante a investigação. **Deixou de ser exceção porque virou a regra geral** — e propriedade de construção não tem como ser esquecida num caminho novo, ao contrário de um ramo condicional.

A migration **nunca foi aplicada em ambiente algum**: ela vive só na branch da #691, e `apps/api/src` na `develop` não tem arquivo de moderação. Alterá-la não exigiu reparo de dados.

## Verificação

- **71 de 71** asserções das sete suítes puras de moderação passam (Node 22, sem `node_modules`).
- Casos novos exaustivos, com contagem **exata** e não mínima, para que a varredura não possa encolher em silêncio: 168 combinações de ação × estado × status na política; 35 transições aplicadas na transação; 30 no contrato de esquema.
- **Quatro mutantes de comportamento mortos**, com md5 conferido antes de cada um e a restauração conferida depois: reintroduzir a escrita em `Event` (mata 4 casos), a política voltar a produzir status (2), desligar um ponto de consumo barrado (2), a trilha perder o status observado (4).
- O contrato de esquema é afirmado **lendo a migration e o `.prisma`**, não de memória: se alguém reintroduzir a coluna num lado só, a suíte reprova.
- **Não executado nesta sessão:** as quatro suítes de `tests-postgres`. Elas importam de `../dist` e exigem `nest build` e Prisma Client, que não existem no ambiente efêmero sem rede. Foram editadas por leitura, com `node --check` em cada arquivo, e a confirmação depende do job `Migration e integração` depois da sincronização da branch.

## Pendente

1. **Commit de merge da `develop`** na branch, a cargo do ChatGPT: conflito de um arquivo e dois trechos em `event-publication-public.service.ts`, resolvido mantendo as duas cláusulas — `visibleInPublicCatalog` da `develop` e o recorte de moderação.
2. **Revalidação da moderação dentro das doze transações do balcão** (`event-desk.service.ts`), que fecha o achado de leitura fora da transação até onde dá sem lock por evento. Depende de CI respondendo na PR.

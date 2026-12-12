# Roteiro de testes humanos — etiquetas, credenciamento e jornada do organizador

Data: 03/12/2026. Base: `develop@469c0fec` + #741 (`7a0702d2`) + `cursor/741-validacao-final`.
Escopo: apenas funcionalidades existentes. Nada aqui autoriza liberar produção, trocar `main`
ou enviar e-mail/cobrança reais.

## 1. O que este roteiro assume (e o que não foi comprovado)

| Item | Estado | Evidência |
| --- | --- | --- |
| Homologação publicada | **Não acessada** por esta tarefa (sem URL, usuário nem credencial) | — |
| Conferência visual real (mobile 320/390 px, leitor de tela, impressora térmica 80 × 30) | **Pendente — exige pessoa e hardware** | — |
| Leitura do QR e do código de barras compacto por leitor físico | **Pendente — exige hardware** | cálculo de módulo ≥ 0,25 mm e zona silenciosa ≥ 2,5 mm provado por teste, não por leitor |
| Catraca/turnstile | Aceita **somente QR** (não aceita o alias do código de barras; igual ao comportamento anterior) | `turnstile.service.ts` |
| Crachá de expositor/CAEX | Usa **impressão própria em A4**, não a etiqueta 80 × 30 | `exhibitor-caex.tsx` `printBadge` |
| Pagamento real, e-mail real | Não testar com dinheiro ou destinatário real | decisões de governança |

## 2. Pré-requisitos de acesso

- Usuário **organizador** (OWNER/ADMIN/MANAGER) de uma organização de teste, com e-mail verificado.
- Um segundo usuário **operador** (OPERATOR) da mesma organização, sem concessões, para provar os bloqueios.
- Um usuário de **outra organização** com evento próprio, para provar o isolamento.
- Um participante de teste (e-mail próprio; CPF válido de teste ou documento estrangeiro).
- Impressora térmica de 80 × 30 mm e um leitor de QR/código de barras, quando houver.

## 3. Caminhos de navegação

| Tela | Caminho |
| --- | --- |
| Entrar / cadastrar | `/login`, `/cadastro` |
| Meus eventos / novo evento | `/painel`, `/eventos/novo` |
| Painel do evento | `/eventos/{id}/painel` |
| Divulgação (editar/publicar) | `/eventos/{id}/painel/divulgacao` |
| Categorias e lotes | `/eventos/{id}/painel/inscricoes/categorias-lotes` |
| Ficha de inscrição | `/eventos/{id}/painel/inscricoes/ficha` |
| Cupons, convites e cortesias | `/eventos/{id}/painel/inscricoes/beneficios` |
| Inscrições | `/eventos/{id}/painel/inscricoes` |
| Credenciamento e check-in (posto) | `/eventos/{id}/painel/check-in` |
| Relatórios | `/eventos/{id}/painel/relatorios` |
| Permissões / operadores | `/eventos/{id}/painel/permissoes` |
| Minhas permissões (operador) | `/eventos/{id}/painel/minhas-permissoes` |
| Expositores, CAEX | `/eventos/{id}/painel/expositores`, `/eventos/{id}/painel/caex` |
| Página pública / inscrição | `/evento/{slug}`, `/evento/{slug}/inscricao` |
| Área do Participante | `/participante`, `/evento/{slug}/participante` |
| Totem (autoatendimento) | `/evento/{slug}/autoatendimento` |
| Área da empresa expositora | `/evento/{slug}/expositor` |

## 4. Cenários

### A — Etiqueta (#741)

1. Em **Credenciamento e check-in → Configuração de etiquetas**, abra o modelo da categoria.
   - **Esperado:** existe **uma única** prévia da etiqueta; papel padrão 8×3 cm (80 × 30 mm) em evento novo.
2. Marque **Código QR** e **Código de barras**.
   - **Esperado:** os dois aparecem lado a lado na faixa inferior; nome/empresa reduzem a fonte para caber.
3. Troque o papel para 6×3 cm com os dois códigos.
   - **Esperado:** a prévia **avisa que não cabe** e bloqueia impressão (o código compacto de 32 dígitos exige ~58 mm de barras).
     A prévia usa um código de exemplo com o comprimento real; o aviso deve ser o mesmo do posto.
4. Emita a etiqueta de um participante confirmado (**Imprimir etiqueta**/**Imprimir credencial**).
   - **Esperado:** o código de barras tem 32 dígitos começando em `92`; layout idêntico ao da prévia.
5. Emita novamente (segunda via).
   - **Esperado:** o **mesmo** código de barras; o posto exige confirmar como reimpressão.
6. No totem, identifique o participante e imprima; use **Imprimir de novo** quando oferecido.
   - **Esperado:** mesma etiqueta; se não couber, o totem **não imprime** e orienta procurar o atendimento.
7. Verifique o conteúdo impresso.
   - **Esperado:** sem e-mail, telefone, documento, data de nascimento ou foto. Campos personalizados de tipo
     documento, e-mail, telefone, foto e consentimento **não aparecem** na lista de campos da etiqueta.
8. Leia a etiqueta impressa pelo QR e pelo código de barras no posto de entrada.
   - **Esperado:** registra a entrada. Credenciais emitidas **antes** do alias (QR/barras antigos) continuam lidas.
   - Leia o código de um evento no posto de **outro evento/organização** → **Esperado:** recusa ("Credencial inválida para este evento").

### B — Jornada completa

| # | Ação | Resultado esperado |
| --- | --- | --- |
| 1 | `/eventos/novo`: criar evento | evento em rascunho, aparece em `/painel` |
| 2 | Categorias e lotes: criar categoria com lote | lote visível e salvo |
| 3 | Divulgação: concluir pendências e publicar (digitar `PUBLICAR`) | status publicado; página pública abre |
| 4 | Divulgação: editar texto do evento publicado | alteração salva **sem** tirar o evento do ar |
| 5 | Benefícios: criar **cupom** de 100% (tipo cupom, desconto 100, limite de usos) | cupom listado |
| 6 | Página pública: inscrever-se usando o cupom | inscrição confirmada sem cobrança, com protocolo |
| 7 | `/participante`: acessar a Área do Participante | inscrição e credencial (QR) visíveis |
| 8 | Posto: buscar por nome/e-mail/documento/protocolo e abrir a pessoa | dados da inscrição |
| 9 | Posto: **Imprimir etiqueta** | etiqueta pronta (cenário A) |
| 10 | Posto: confirmar impressão | uma confirmação; repetir não duplica a primeira via |
| 11 | Posto: **Registrar entrada** | entrada registrada uma única vez |
| 12 | Relatórios | presença/entrada refletem a pessoa |

### C — Operação, permissões e isolamento

1. Entre como operador **sem concessões**: **Esperado:** só "Minhas permissões"; emitir/confirmar etiqueta retorna 403.
2. Conceda `credencial_imprimir`: **Esperado:** operador emite e confirma; o ator gravado é o operador. Revogue → bloqueio imediato.
3. Usuário de outra organização abre o evento por URL direta: **Esperado:** não encontrado/negado, sem dados.
4. Evento encerrado: **Esperado:** Divulgação continua editável pelo organizador; operações de posto seguem as regras do status.

### D — Feira (existente)

1. Expositores e prestadores: cadastrar empresa em `/painel/expositores`; abrir a Área da empresa.
2. CAEX: listar credenciais; imprimir crachá (A4, layout próprio). **Limitação:** não é a etiqueta 80 × 30.
3. Cotas e transferência de credencial de expositor: conforme telas existentes; não há fluxo novo.

### E — Experiência

Percorrer em 320, 390 e 1280 px: navegação do painel, botões desabilitados com motivo, mensagens de erro em português,
estados vazios, foco visível e navegação por teclado, leitor de tela nos formulários e no posto.
Registrar qualquer tela sem saída, carregamento que não termina ou botão sem efeito, com URL e horário.

## 5. Critério de aprovação

Aprovado somente se os cenários A e B passarem em **homologação publicada**, com impressão e leitura em hardware real
e aceite humano. Resultado de teste automatizado não substitui esse aceite.

# G2.14 — execução assistida da prova externa NFS-e Sandbox

## Limites

Somente ambiente isolado de homologação e organização/evento de teste autorizados.
Não utilizar município/produção, clientes reais, logs brutos, API keys ou corpo do provedor no GitHub/chat.
A autorização de teste não é aprovação de merge nem crédito EVO-018.

## Configuração

Credenciais fora do Git, no gerenciador de segredos do ambiente de homologação:

- `EVOLVIA_NFSE_SANDBOX_PROVIDER=enotas`
- `EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID` (organização de teste)
- `EVOLVIA_NFSE_SANDBOX_MUNICIPALITY` (IBGE 7 dígitos autorizado)
- `EVOLVIA_NFSE_SANDBOX_API_KEY` (Basic já codificada do Nota Gateway Homologacao)
- `EVOLVIA_NFSE_SANDBOX_EMPRESA_ID`
- opcional: `EVOLVIA_NFSE_SANDBOX_API_URL` (`https://api.notagateway.com.br` ou host legado `https://api.enotasgw.com.br`)

Sem essas variáveis o registro de transporte fica vazio e as rotas de **preparação**, **autorização**, processamento e conciliação respondem 503 (fail-closed). Assim não se persiste `AUTHORIZED` sem caminho de envio. Produção nunca é registrada.

Compose opt-in (sem secrets no Git), no mesmo padrão do Pix:

```bash
docker compose -f docker-compose.yml -f docker-compose.nfse-sandbox.yml config --quiet
```

## Jornada no painel

1. Confirmar SHA publicado da `develop`, readiness da API/PostgreSQL e ausência de produção.
2. OWNER ativo abre `/eventos/:id/painel/nfse-sandbox` (atalho em Responsável financeiro).
3. Selecionar recibo pago elegível. Se ainda não houver prévia: informar município IBGE, código de serviço e identificador do tomador; o emissor é a organização do evento.
4. Seguir as etapas sem repetir em timeout/estado ambíguo:
   - criar prévia (`PUT .../nfse-draft`) — permitida sem transporte
   - preparar Sandbox (`PUT .../nfse-sandbox/preparation`) — exige transporte armado
   - autorizar (`POST .../emission/authorization` com `confirmation=EMITIR_NFSE`, `environment=SANDBOX`, `provider=enotas`)
   - processar (`POST .../emission/processing`)
   - se `UNKNOWN`/`SENDING`/recuperação: conciliar (`POST .../emission/reconciliation`)
5. Esperado no painel: situação **Emitida no Sandbox** e `documentIssuanceAvailable=true`.

## Verificador operacional

No contêiner da API do candidato, com os mesmos parâmetros compose/projeto do ambiente isolado:

```bash
docker compose exec -T api node scripts/verify-sandbox-evidence.mjs --check-config nfse
docker compose exec -T api node scripts/verify-sandbox-evidence.mjs nfse "$EVENT_ID" "$RECEIPT_ID"
```

O despachante também cobre `refund` (Pix) e `inbox` (JMAP). `--check-config` falha fechado sem chamar provedor.
Esperado na prova NFS-e: JSON `environment=SANDBOX`, `status=ISSUED`, `evidenceHash`.
Só compartilhar resultado sanitizado, SHA e data. Sem evidência externa não fechar D/F da matriz.

## Aceite e rollback

Evidência externa independente da emissão HTTP local, com SHA servido e data, sem segredo nem PII.
Ao terminar, preservar auditoria (`nfse.draft_prepared`, `nfse.sandbox_prepared`, `nfse.emission_*`) e não apagar recibos de teste necessários à reconciliação.

# G2.14 — adaptador eNotas/Nota Gateway SANDBOX, corte 09/12

Provedor autorizado nesta entrega: `enotas` (Nota Gateway, sucessora da eNotas Gateway).

Contrato oficial materializado:
- Base: `https://api.notagateway.com.br` (alternativamente o host legado `https://api.enotasgw.com.br`).
- Autenticação: `Authorization: Basic <API_KEY já codificada>`.
- Emissão: `POST /v1/empresas/{empresaId}/nfes` com `ambienteEmissao=Homologacao` e `idExterno=<idempotencyKey>`.
- Consulta: `GET /v1/empresas/{empresaId}/nfes/porIdExterno/{idExterno}`.

Rotas HTTP protegidas (OWNER ativo, deny-by-default):
- `POST .../nfse-sandbox/emission/authorization`
- `POST .../nfse-sandbox/emission/processing`
- `POST .../nfse-sandbox/emission/reconciliation`

Produção permanece desabilitada: nenhum transporte `PRODUCTION` é registrado. Sem `EVOLVIA_NFSE_SANDBOX_API_KEY` e `EVOLVIA_NFSE_SANDBOX_EMPRESA_ID` o registro fica vazio e as rotas de processamento/conciliação respondem 503.

Aceite desta entrega: CI/unitários do adaptador e HTTP PostgreSQL das rotas. Prova externa Autorizada no município homologado continua dependente das credenciais e da jornada operacional autorizada.

Verificador operacional (imagem da API):

```bash
docker compose exec -T api node scripts/verify-sandbox-nfse.mjs "$EVENT_ID" "$RECEIPT_ID"
```

Esperado: JSON `environment=SANDBOX`, `status=ISSUED`, `evidenceHash`. Sem secrets/config o script falha fechado.

Painel do organizador (OWNER): `/eventos/:id/painel/nfse-sandbox`, com lista mínima `GET .../financial-responsibility/receipts` e a mesma sequência HTTP acima. Roteiro da prova externa: `2026-12-09-nfse-sandbox-external-evidence.md`.

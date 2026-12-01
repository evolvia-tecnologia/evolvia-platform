# Candidato experimental — isolamento do proxy Master (#740)

Status: DRAFT, não autorizado para publicação. Complementa a política de confiança exata da #740; não encerra sua discussão de revisão.

## Contrato de topologia

Nginx de borda no host (UID 33) termina TLS, substitui X-Forwarded-For por remote_addr, fixa host/proto e remove Forwarded. Somente o location /api/ encaminha pelo socket Unix de um sidecar dedicado. O sidecar não abre porta TCP de entrada. O diretório de socket deve ser exclusivo deste ambiente, proprietário 33:33, modo 0700, montado apenas no sidecar e acessível ao Nginx host. O Compose recusa criar automaticamente o diretório. O sidecar sai se o modo/proprietário não corresponder. O Nginx host precisa encaminhar a URI sem o prefixo /api/, mantendo a sanitização já aplicada; exemplo de sintaxe de upstream: proxy_pass http://unix:/CAMINHO_PRIVADO/api.sock:/; . Não substituir o arquivo ativo sem revisão de todas as locations e nginx -t.

A API participa da rede interna existente e de uma rede dedicada internal=true, compartilhada somente com o sidecar. A política da #740 confia exclusivamente no IPv4 individual desse sidecar; não no gateway. Não usar CIDR como trusted proxy, não escolher subnet/IP presumidos. Selecionar imagem nginx oficial por digest verificado e subnet sem colisão após inspeção do ambiente descartável. DNS Docker resolve novamente api após recriação. O override mantém a porta loopback original da API para compatibilidade com deploy/health atuais, mas esse caminho deve ser tratado como não confiável. A retirada definitiva da porta publicada requer adaptar os checks de deploy separadamente. Root, daemon Docker e processos com o mesmo UID de borda são parte da base confiável; não alegar isolamento contra esses atores. Uma instância de sidecar por diretório; não compartilhar com outra Matriz, não escalonar réplicas nesse socket. O sidecar usa restart=no nesta candidata: recuperação automática, ordenação de boot e remoção de socket obsoleto precisam ser validadas antes de adoção.

## Aceitação obrigatória em ambiente descartável

1. Validar Compose com arquivo base primeiro e override segundo, sem segredos em logs; validar nginx -t no sidecar e no host de teste. Verificar exatamente duas interfaces na API e somente uma rede interna no sidecar, nenhuma porta publicada/listener TCP no sidecar. Verificar imagem por digest, UID, diretório e socket.
2. A partir de dois clientes distintos, executar jornada de primeiro acesso e conferir origem e chaves de limite distintas. Repetir com X-Forwarded-For, Forwarded, X-Real-IP e X-Forwarded-Host forjados na borda: identidade de origem não deve mudar.
3. Como usuário host não privilegiado diferente de UID 33, tentar conectar ao socket e comprovar EACCES; tentar acesso loopback e IP interno da API com cabeçalho forjado e comprovar que não é aceito como origem confiável. Repetir a partir do contêiner Web e outro contêiner sem acesso à rede dedicada. Não registrar IP bruto em evidências compartilhadas.
4. Recriar API e sidecar; confirmar resolução DNS, ausência de colisão de socket, identidade exata do proxy, Web/API, readiness, upload e rotas com query string. Confirmar comportamento de falha fechada quando socket ou sidecar indisponível, sem fallback automático para gateway confiável.
5. Integrar verificação ao procedimento de publicação; validar reinício do host e recuperação supervisionada. Validar rollback em ambiente descartável: suspender inscrição Master, retirar confiança no sidecar, restaurar upstream anterior e recriar API, conferir saúde. Nenhuma alteração no firewall ou no servidor ativo nesta candidata.

Sem execução real dos testes de topologia, sem crédito de homologação, sem fechamento da discussão, sem merge desta PR experimental em develop.

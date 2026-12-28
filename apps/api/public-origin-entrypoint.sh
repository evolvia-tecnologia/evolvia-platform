#!/bin/sh
# O deploy automático de homologação não executa o deploy.sh versionado, então
# EVOLVIA_PUBLIC_BASE_URL pode chegar ao contêiner com o padrão local do Compose.
# Somente o projeto Compose de homologação recebe a origem pública canônica.
set -eu

if [ "${EVOLVIA_COMPOSE_PROJECT:-}" = "evolvia-staging" ]; then
  case "${EVOLVIA_PUBLIC_BASE_URL:-}" in
    "" | "http://localhost:3000" | "http://localhost:3000/")
      EVOLVIA_PUBLIC_BASE_URL="https://homologacao.evolviatecnologia.com"
      export EVOLVIA_PUBLIC_BASE_URL
      ;;
  esac
fi

exec "$@"

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8080}"
LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || echo 'localhost')"

if [[ "${HTTPS:-0}" == "1" ]]; then
  HTTPS_PORT="${HTTPS_PORT:-8443}"
  CERT_DIR="data/certs"
  mkdir -p "$CERT_DIR"
  if [[ ! -f "$CERT_DIR/cert.pem" || ! -f "$CERT_DIR/key.pem" ]]; then
    openssl req -x509 -newkey rsa:2048 -nodes \
      -keyout "$CERT_DIR/key.pem" -out "$CERT_DIR/cert.pem" -days 365 \
      -subj "/CN=${LAN_IP}" \
      -addext "subjectAltName=IP:${LAN_IP},IP:127.0.0.1,DNS:localhost"
  fi
  echo "Starting Picute Studio (HTTPS) on https://${LAN_IP}:${HTTPS_PORT}"
  exec uv run uvicorn app.server:app --host 0.0.0.0 --port "${HTTPS_PORT}" \
    --ssl-keyfile "$CERT_DIR/key.pem" --ssl-certfile "$CERT_DIR/cert.pem"
else
  echo "Starting Picute Studio on http://localhost:${PORT} (LAN: http://${LAN_IP}:${PORT})"
  exec uv run uvicorn app.server:app --host 0.0.0.0 --port "${PORT}"
fi

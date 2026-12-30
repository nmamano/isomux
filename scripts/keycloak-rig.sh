#!/usr/bin/env bash
# A real Keycloak for server/company-sign-in/keycloak.live.test.ts, on
# https://localhost:18443, with a certificate authority of its own as a company
# has one. Needs Docker and openssl.
#
#   scripts/keycloak-rig.sh start <empty dir>
#   ISOMUX_TEST_KEYCLOAK=1 NODE_EXTRA_CA_CERTS=<dir>/ca.pem \
#     bun test server/company-sign-in/keycloak.live.test.ts
#   scripts/keycloak-rig.sh stop
#
# For the closed test office (scripts/closed-office), which starts its own:
#
#   scripts/keycloak-rig.sh image                    prints the image
#   scripts/keycloak-rig.sh certificates <empty dir> <host>
#
# KEYCLOAK_IMAGE names another version, and KEYCLOAK_NAME the container. The
# realm is server/test-support/keycloak-realm.json. Its passwords, and the
# admin's, are for this container only.
set -euo pipefail

IMAGE=${KEYCLOAK_IMAGE:-quay.io/keycloak/keycloak:26.8.4@sha256:d6fa62cdbf02f731d58ecc23d26dc90d3696a7bd839d6452189ad19b454bb165}
NAME=${KEYCLOAK_NAME:-isomux-keycloak}
PORT=18443
READY_SECONDS=300
REPO=$(cd "$(dirname "$0")/.." && pwd)

usage() {
  echo "usage: keycloak-rig.sh start <empty dir> | stop | image | certificates <empty dir> <host>" >&2
  exit 2
}

# Of an authority of its own, for one host name, for 2 days.
certificates() {
  mkdir -p "$1"
  cd "$1"
  [[ -z "$(ls -A)" ]] || usage
  sign "$2" 2> openssl.log || { cat openssl.log >&2; exit 1; }
}

sign() {
  local key=(-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes)
  openssl req -x509 "${key[@]}" -days 2 -subj "/CN=Company test CA" \
    -addext "basicConstraints=critical,CA:TRUE" -keyout ca.key -out ca.pem
  openssl req "${key[@]}" -subj "/CN=$1" -keyout server.key -out server.csr
  printf 'subjectAltName=DNS:%s\nbasicConstraints=CA:FALSE\n' "$1" > server.ext
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial \
    -days 2 -extfile server.ext -out server.pem
  # The container runs as another user.
  chmod 644 server.key server.pem
}

start() {
  certificates "$1" localhost
  docker run -d --name "$NAME" --memory 2g -p "127.0.0.1:$PORT:8443" \
    -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
    -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin-password \
    -v "$REPO/server/test-support/keycloak-realm.json:/opt/keycloak/data/import/acme-realm.json:ro" \
    -v "$PWD/server.pem:/certs/server.pem:ro" \
    -v "$PWD/server.key:/certs/server.key:ro" \
    "$IMAGE" start-dev --import-realm --hostname="https://localhost:$PORT" \
    --https-certificate-file=/certs/server.pem \
    --https-certificate-key-file=/certs/server.key > /dev/null
  local end=$((SECONDS + READY_SECONDS))
  until curl -sf --max-time 5 --cacert ca.pem -o /dev/null \
    "https://localhost:$PORT/realms/acme/.well-known/openid-configuration"; do
    if ((SECONDS > end)) || [[ "$(docker inspect -f '{{.State.Running}}' "$NAME")" != true ]]; then
      docker logs --tail 60 "$NAME" >&2
      echo "keycloak-rig: not ready" >&2
      exit 1
    fi
    sleep 2
  done
  docker logs "$NAME" > keycloak.log 2>&1
  grep -m1 -oE 'Keycloak [0-9.]+ on JVM' keycloak.log || true
}

case "${1:-}" in
  start) [[ $# -eq 2 ]] || usage; start "$2" ;;
  stop) docker rm -f "$NAME" > /dev/null ;;
  image) echo "$IMAGE" ;;
  certificates) [[ $# -eq 3 ]] || usage; certificates "$2" "$3" ;;
  *) usage ;;
esac

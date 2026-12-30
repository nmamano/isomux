#!/usr/bin/env bash
# Starts and removes a closed test office: README.md in this folder.
#
#   office.sh build TAG [REVISION]   the office image of a commit, with stub engines
#   office.sh up NAME TAG            the network, the office, the provider, the
#                                    tester and the guest
#   office.sh down NAME              removes them, with the office's data
#
# The office is NAME-office, the company's Keycloak NAME-provider, the tester
# NAME-tester, the guest with the stand-ins NAME-guest, the network NAME-net
# and the volume NAME-data. All carry the label isomux.closed-office=NAME, and
# down removes nothing without it.
set -euo pipefail
cd "$(dirname "$0")/../.."

LABEL=isomux.closed-office
ORIGIN=https://office.closed.test
PROVIDER=provider.closed.test
CERTS=
trap '[[ -z "$CERTS" ]] || rm -rf "$CERTS"' EXIT

die() {
  echo "office.sh: $*" >&2
  exit 1
}

check_name() {
  [[ "${1:-}" =~ ^[a-z0-9][a-z0-9-]{2,40}$ ]] || die "a name of 3 to 41 lowercase letters, digits and hyphens is needed"
}

random_key() {
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

up() {
  local name=$1 tag=$2 major image conf=/opt/keycloak/conf
  # Only Docker 28 and later knows the isolated gateway mode, and an older
  # one takes the option without a word: the network then has an address on
  # the host, where the host's own services answer.
  major=$(docker version --format '{{.Server.Version}}' | cut -d. -f1)
  ((major >= 28)) || die "Docker 28 or later is needed (this is $major)"
  docker image inspect "$tag" > /dev/null
  docker network create --internal --ipv6=false --label "$LABEL=$name" \
    -o com.docker.network.bridge.gateway_mode_ipv4=isolated "$name-net" > /dev/null
  docker volume create --label "$LABEL=$name" "$name-data" > /dev/null
  # A company's Keycloak, with a certificate of the company's own authority. The
  # key of that authority goes nowhere. The admin's password is new for each
  # office. Keycloak starts slowly: the seed waits for it.
  image=$(bash scripts/keycloak-rig.sh image)
  CERTS=$(mktemp -d)
  bash scripts/keycloak-rig.sh certificates "$CERTS" "$PROVIDER"
  docker create --name "$name-provider" --label "$LABEL=$name" \
    --network "$name-net" --network-alias "$PROVIDER" \
    --memory 1g --memory-swap 1g --cpus 2 --pids-limit 1000 \
    -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
    -e KC_BOOTSTRAP_ADMIN_PASSWORD="$(random_key)" \
    "$image" start-dev --hostname="https://$PROVIDER:8443" \
    --https-certificate-file="$conf/server.pem" \
    --https-certificate-key-file="$conf/server.key" > /dev/null
  docker cp -q "$CERTS/server.pem" "$name-provider:$conf/server.pem"
  docker cp -q "$CERTS/server.key" "$name-provider:$conf/server.key"
  docker start "$name-provider" > /dev/null
  # The seccomp profile of deploy/container/compose.yaml. The setup key is new
  # for each office. Bun reads NODE_EXTRA_CA_CERTS at its start.
  docker create --name "$name-office" --label "$LABEL=$name" \
    --network "$name-net" --network-alias office \
    --memory 4g --memory-swap 4g --cpus 3 --pids-limit 2000 \
    --security-opt seccomp=deploy/container/seccomp/chromium.json \
    -e ISOMUX_PUBLIC_URL="$ORIGIN" \
    -e ISOMUX_SETUP_KEY="$(random_key)" \
    -e NODE_EXTRA_CA_CERTS=/etc/company-ca.pem \
    -v "$name-data:/var/data" "$tag" > /dev/null
  chmod 644 "$CERTS/ca.pem"
  docker cp -q "$CERTS/ca.pem" "$name-office:/etc/company-ca.pem"
  docker start "$name-office" > /dev/null
  # The tester has the same programs and the office's code, and no data.
  docker run -d --name "$name-tester" --label "$LABEL=$name" \
    --network "$name-net" --network-alias tester \
    --memory 2g --memory-swap 2g --cpus 2 --pids-limit 1000 \
    --user node --workdir /home/node --entrypoint sleep "$tag" infinity > /dev/null
  # The stand-ins of a paired browser and computer (guest-stand-in.ts), which
  # the seed puts there.
  docker run -d --name "$name-guest" --label "$LABEL=$name" \
    --network "$name-net" --network-alias guest \
    --memory 512m --memory-swap 512m --cpus 1 --pids-limit 200 \
    --user node --workdir /home/node --entrypoint bash "$tag" \
    -c 'while :; do [ -f devices.json ] && bun stand-in.js devices.json; sleep 1; done' > /dev/null
  echo "up: $name-office, $name-provider, $name-tester, $name-guest"
}

down() {
  local name=$1 kind id
  for id in $(docker ps -aq --filter "label=$LABEL=$name"); do
    docker rm -f "$id" > /dev/null
  done
  for kind in volume network; do
    for id in $(docker "$kind" ls -q --filter "label=$LABEL=$name"); do
      docker "$kind" rm "$id" > /dev/null
    done
  done
  echo "down: $name"
}

case "${1:-}" in
  build)
    [[ $# == 2 || $# == 3 ]] || die "usage: build TAG [REVISION]"
    bash scripts/split-rig.sh build-member "$2" "${3:-HEAD}"
    ;;
  up)
    [[ $# == 3 ]] || die "usage: up NAME TAG"
    check_name "$2"
    up "$2" "$3"
    ;;
  down)
    [[ $# == 2 ]] || die "usage: down NAME"
    check_name "$2"
    down "$2"
    ;;
  *)
    sed -n '2,12p' "$0" >&2
    exit 2
    ;;
esac

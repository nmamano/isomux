#!/usr/bin/env bash
# Read whether Ubuntu asks for a restart, or restart the box once.
#
# A new server installs a kernel at its first boot and does not load it. The
# setup restarts the box before the customer gets in (restart_for_updates in
# handlers.ts).
#
# The boot id is what makes a repeat safe: the box compares it and restarts in
# one script, so a box that already restarted is never restarted again.
#
# NEVER run this with an argument on a machine you want to keep running.
#
# The read also removes the first boot's needrestart drop-in
# (NEEDRESTART_DROPIN in contabo/adapter.ts): the setup's package runs are over
# here, and the next upgrades must restart the network services again.
#
# Usage (as root):
#   restart-for-updates.sh             RESULT: needed <boot id>
#                                      RESULT: not-needed <boot id>
#   restart-for-updates.sh <boot id>   RESULT: restarting   the box is on that boot
#                                      RESULT: restarted    it is on another one

set -euo pipefail

recorded=${1:-}
current=$(cat /proc/sys/kernel/random/boot_id)

if [ -z "$recorded" ]; then
  rm -f /etc/needrestart/conf.d/isomux-setup-network.conf >&2 || true
  if [ -e /var/run/reboot-required ]; then
    echo "RESULT: needed $current"
  else
    echo "RESULT: not-needed $current"
  fi
  exit 0
fi

if [ "$recorded" != "$current" ]; then
  echo "RESULT: restarted"
  exit 0
fi

# A restart from inside shuts the services down cleanly. The provider's own
# restart is a hard reset.
systemctl --no-block reboot
echo "RESULT: restarting"

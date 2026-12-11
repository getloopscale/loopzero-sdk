#!/usr/bin/env bash
# Installs bubblewrap and enables unprivileged user namespaces, so the kernel-confinement
# tests (packages/sdk/tests/linux-sandbox-integration.test.ts) run instead of skipping.
#
# M75: the itLive cases in that file prove REAL kernel confinement (blocks writes outside the
# workspace, blocks network, seccomp blocks ptrace and AF_INET). Without bwrap they SKIP, and a
# skipped test is reported green: the M75 review proved by mutation that, without this step,
# swapping buildSeccompFilter for a filter denying NOTHING passed.
#
# `apt install` alone is not enough: Ubuntu 24.04 blocks unprivileged user namespaces via
# AppArmor and the active detection fails. The smoke test at the end FAILS the script if userns
# stays blocked; without it we would be back to empty green.
#
# B-119: `apt-get update` once hung for 1689 seconds on a mirror that trickled ~9 MB of
# indexes at 1008 B/s (run 32275461285, job `validate (node 22)`; run 32293483907 has the same
# shape). apt cannot catch that itself, because Acquire::http::Timeout measures socket
# INACTIVITY and the mirror was not inactive. So:
#   1. `command -v bwrap` short-circuits, which is free and correct on the day the runner
#      image ships bubblewrap itself.
#   2. `apt-get update` leaves the critical path. The package is 50.2 kB and installs zero
#      dependencies ("0 upgraded, 1 newly installed"), so the indexes were never needed.
#   3. Every network call is bounded twice, by curl's own --max-time and by `timeout`, and
#      tried against two independent mirrors before apt is reached at all.
#   4. The calling step carries `timeout-minutes: 6` as the backstop for whatever these inner
#      bounds miss.
#
# Honest about scope: this removes the measured hang site and caps the blast radius at about
# 6 minutes with a named cause. It cannot promise that no Ubuntu mirror is ever slow.
#
# One copy, called by every job that runs a test suite. It used to be pasted into two jobs
# with a comment asking that the copies stay byte-identical, because the coverage floors were
# calibrated on the suite as it runs with bubblewrap present.
set -euo pipefail

# Pinned against the SIGNED archive index rather than against a mirror. As of 2026-08-19,
# dists/noble-updates/main/binary-amd64/Packages declares for this filename: Size 50178,
# SHA256 1b506492bd...62a, and Depends libc6 / libcap2 / libselinux1, all three in the
# Ubuntu 24.04 base system. Both mirrors served exactly those bytes. dpkg is handed nothing
# that fails the checksum, so skipping apt costs no integrity.
BWRAP_DEB="bubblewrap_0.9.0-1ubuntu0.1_amd64.deb"
BWRAP_SHA256="1b506492bd9c7fd0cdb4f02ac822f1d3e336b0aead5113c1239baf8db5db562a"

install_bwrap() {
  if command -v bwrap >/dev/null 2>&1; then
    echo "bwrap already present, nothing to install"
    return 0
  fi

  for host in azure.archive.ubuntu.com archive.ubuntu.com; do
    echo "${host}: fetching ${BWRAP_DEB} (50 kB, no dependencies to resolve)"
    if timeout 70 curl --fail --silent --show-error --location \
         --connect-timeout 10 --max-time 60 \
         -o "/tmp/${BWRAP_DEB}" \
         "http://${host}/ubuntu/pool/main/b/bubblewrap/${BWRAP_DEB}" \
       && echo "${BWRAP_SHA256}  /tmp/${BWRAP_DEB}" | sha256sum --check --status \
       && sudo dpkg --install "/tmp/${BWRAP_DEB}"; then
      return 0
    fi
    echo "::warning::${host} did not serve a verified bubblewrap .deb within 70s"
  done

  # Last resort, and the reason the pinned version above is safe to hardcode: Ubuntu drops
  # superseded builds from pool/, so the day 0.9.0-1ubuntu0.2 is published the URLs 404 and
  # this branch restores the old behaviour. Slower, but never red, and bounded.
  echo "::warning::no mirror served the pinned .deb, falling back to apt-get, bounded at 5 minutes"
  sudo timeout 180 apt-get update && sudo timeout 120 apt-get install -y bubblewrap
}

if ! install_bwrap; then
  echo "::error::bubblewrap could not be installed: every Ubuntu mirror path was exhausted inside its time budget. This is an infrastructure failure, not a code defect, so re-run the job. Measured 2026-08-20: a fallback mirror dribbled ~9 MB of apt indexes at 1008 B/s for 1689s and hit the 30-minute job cap, so this script fetches the pinned .deb directly and bounds every call twice."
  exit 1
fi

sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 || true
bwrap --unshare-user --unshare-net --ro-bind / / /bin/true && echo "bwrap OK: unprivileged userns enabled"

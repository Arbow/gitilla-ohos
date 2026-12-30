#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
bash tools/device.sh install -r "$OUT/entry-default-signed.hap" | tee .work/install.log
grep -qi 'success' .work/install.log
bash tools/device.sh shell "aa start -a EntryAbility -b $BUNDLE"
sleep 2
bash tools/device.sh shell "pidof $BUNDLE"

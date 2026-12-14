#!/bin/sh
# Safe staged update: no payment or card delivery is enabled. Run on the existing server as root.
set -eu
umask 077
repo=/opt/niuniu-qq-shop
envfile=/etc/niuniu-qq-shop/runtime.env
name=niuniu-qq-shop
revision=3c9db52c9f8304da28f5b1eccffbfae763ab8521
test -s "$envfile"
test "$(docker inspect -f '{{.State.Running}}' "$name")" = true
# Stop before making changes if the existing container has custom mounts or host networking.
test "$(docker inspect -f '{{len .Mounts}}' "$name")" = 0
test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$name")" = bridge || test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$name")" = default
test "$(git -C "$repo" remote get-url origin)" = https://github.com/Roycej132581/zan-app-ios1.git
git -C "$repo" fetch origin niuniu-qq-shop
git -C "$repo" merge-base --is-ancestor "$revision" FETCH_HEAD
tmp="$(mktemp -d)"
backup="$name-backup-$(date +%s)"
tag="niuniu-qq-shop:v1.6-$(printf '%s' "$revision" | cut -c1-8)"
renamed=0
stopped=0
success=0
cleanup(){
  if [ "$success" -ne 1 ]; then
    if [ "$renamed" -eq 1 ]; then
      docker rm -f "$name" >/dev/null 2>&1 || true
      docker rename "$backup" "$name" >/dev/null && docker start "$name" >/dev/null || echo ROLLBACK_NEEDS_ATTENTION
    elif [ "$stopped" -eq 1 ]; then docker start "$name" >/dev/null || true
    fi
    echo UPDATE_NOT_COMPLETED
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
git -C "$repo" archive "$revision" | tar -x -C "$tmp"
docker build -t "$tag" -f "$tmp/qq-shop/Dockerfile" "$tmp"
docker stop "$name" >/dev/null
stopped=1
docker rename "$name" "$backup"
renamed=1
docker run -d --name "$name" --restart unless-stopped --env-file "$envfile" -e SHOP_PAYMENT_ENABLED=false -e SHOP_PAYMENT_VERIFIED=false -e SHOP_QQ_DELIVERY_ENABLED=false --log-opt max-size=10m --log-opt max-file=3 "$tag" >/dev/null
i=0
while [ "$i" -lt 20 ]; do
  if docker logs "$name" 2>&1 | grep -q 'Shopping bot READY' && [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ]; then
    success=1
    echo UPDATE_OK_PAYMENT_DISABLED
    echo "Previous container retained stopped: $backup"
    exit 0
  fi
  i=$((i+1))
  sleep 3
done
exit 1

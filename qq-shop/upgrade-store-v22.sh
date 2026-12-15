#!/bin/sh
# Upgrade group menu support without changing public payment state.
# Does not resume checkout or create an order.
set -eu
umask 077
repo=/opt/niuniu-qq-shop
envfile=/etc/niuniu-qq-shop/runtime.env
name=niuniu-qq-shop
revision=350090481ae230817f378aa11341cc89e13e15d2
test -s "$envfile"
test "$(docker inspect -f '{{.State.Running}}' "$name")" = true
# Stop before making changes if the existing container has custom mounts or host networking.
test "$(docker inspect -f '{{len .Mounts}}' "$name")" = 0
test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$name")" = bridge || test "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$name")" = default
test "$(git -C "$repo" remote get-url origin)" = https://github.com/Roycej132581/zan-app-ios1.git
git -C "$repo" fetch origin niuniu-qq-shop
git -C "$repo" merge-base --is-ancestor "$revision" FETCH_HEAD
# Require scoped worker access; use only non-mutating invalid checkout and claim requests.
docker exec "$name" node --input-type=module -e '
const shop=await fetch("https://qq.qqniu.cn/items",{redirect:"error",signal:AbortSignal.timeout(12000)});
if(!shop.ok||!(await shop.json()).items?.length)throw Error("STORE_NOT_READY");
for(const key of ["SHOP_PAYMENT_ENABLED","SHOP_PAYMENT_VERIFIED","SHOP_QQ_DELIVERY_ENABLED"])if(process.env[key]!=="true")throw Error("EXISTING_PAYMENT_CONFIGURATION_MISMATCH");
const base="https://niuniu-qq-shop-admin.roycej132.workers.dev";
async function check(path,token,expected,body={}){
 if(!/^[a-f0-9]{64}$/.test(token||""))throw Error("MISSING_SCOPED_TOKEN");
 const r=await fetch(base+path,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(15000)});
 const d=await r.json();
 if(r.status!==400||!expected.includes(d.error))throw Error("STAGE_PRECHECK_"+r.status+"_"+(typeof d.error==="string"&&/^[A-Z_]{1,50}$/.test(d.error)?d.error:"UNKNOWN"));
}
await check("/bot/checkout",process.env.SHOP_BOT_REQUEST_TOKEN,["PAYMENT_PAUSED","PRICE_CHANGED"],{openid:"upgrade-check-no-customer",sku:"invalid-upgrade-sku",cents:1});
await check("/bot/claim",process.env.SHOP_BOT_DELIVERY_TOKEN,["INVALID_INPUT"]);
console.log("WORKER_READY_PAYMENT_STATE_UNCHANGED");
'
tmp="$(mktemp -d)"
backup="$name-backup-$(date +%s)"
tag="niuniu-qq-shop:v2.2-$(printf '%s' "$revision" | cut -c1-8)"
renamed=0
stopped=0
success=0
cleanup(){
  if [ "$success" -ne 1 ]; then
    if [ "$renamed" -eq 1 ]; then
      if docker inspect "$name" >/dev/null 2>&1; then docker stop "$name" >/dev/null && docker rename "$name" "$backup-failed"; fi
      docker rename "$backup" "$name" >/dev/null && docker start "$name" >/dev/null || echo ROLLBACK_NEEDS_ATTENTION
    elif [ "$stopped" -eq 1 ]; then docker start "$name" >/dev/null || true
    fi
    echo UPDATE_NOT_COMPLETED
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
git -C "$repo" archive "$revision" qq-shop | tar -x -C "$tmp"
docker build -t "$tag" -f "$tmp/qq-shop/Dockerfile" "$tmp"
docker run --rm --entrypoint node "$tag" --input-type=module -e 'import {configuration} from "./bot-runtime.mjs"; import {groupMenuReply} from "./bot-group.mjs"; if(typeof configuration!=="function"||typeof groupMenuReply!=="function")process.exit(1); console.log("PACKAGED_GROUP_RUNTIME_OK")'
docker stop "$name" >/dev/null
stopped=1
docker rename "$name" "$backup"
renamed=1
docker run -d --name "$name" --restart unless-stopped --env-file "$envfile" -e SHOP_WEB_URL=https://qq.qqniu.cn -e SHOP_PAYMENT_ENABLED=true -e SHOP_PAYMENT_VERIFIED=true -e SHOP_QQ_DELIVERY_ENABLED=true --log-opt max-size=10m --log-opt max-file=3 "$tag" >/dev/null
i=0
while [ "$i" -lt 20 ]; do
  if docker logs "$name" 2>&1 | grep -q 'Shopping bot READY' && [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ]; then
    success=1
    echo V22_MALL_MENU_READY_PAYMENT_STATE_UNCHANGED
    echo "Previous container retained stopped: $backup"
    exit 0
  fi
  i=$((i+1))
  sleep 3
done
exit 1

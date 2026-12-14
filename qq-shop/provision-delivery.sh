#!/bin/sh
# Provision the scoped delivery credential only; do not enable real payment or delivery.
set -eu
umask 077
envfile=/etc/niuniu-qq-shop/runtime.env
repo=/opt/niuniu-qq-shop
name=niuniu-qq-shop
test "$(id -u)" = 0
test -s "$envfile"
test "$(docker inspect -f '{{.State.Running}}' "$name")" = true
test "$(git -C "$repo" remote get-url origin)" = https://github.com/Roycej132581/zan-app-ios1.git
tmp=$(mktemp "$envfile.XXXXXX")
upgrade=$(mktemp)
cleanup(){ stty echo </dev/tty 2>/dev/null || true; unset admin token; rm -f "$tmp" "$upgrade"; }
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
printf 'Enter existing SHOP_ADMIN_TOKEN (hidden): ' >/dev/tty
stty -echo </dev/tty
IFS= read -r admin </dev/tty
stty echo </dev/tty
printf '\n' >/dev/tty
token=$(printf '%s' "$admin" | docker exec -i "$name" node --input-type=module -e '
import {readFileSync} from "node:fs";
import {createHmac,timingSafeEqual} from "node:crypto";
const admin=readFileSync(0,"utf8").trim();
if(!/^[A-Za-z0-9_-]{32,128}$/.test(admin))process.exit(2);
const derive=scope=>createHmac("sha256",admin).update(scope).digest("hex");
const old=process.env.SHOP_BOT_REQUEST_TOKEN||"";
const expected=derive("niuniu-shop-bot-requests-v1");
if(old.length!==expected.length||!timingSafeEqual(Buffer.from(old),Buffer.from(expected)))process.exit(3);
const delivery=derive("niuniu-shop-bot-delivery-v1");
try{
 const r=await fetch("https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/claim",{method:"POST",headers:{Authorization:"Bearer "+delivery,"Content-Type":"application/json"},body:"{}",redirect:"error",signal:AbortSignal.timeout(15000)});
 const d=await r.json();
 if(r.status!==503||d.error!=="DELIVERY_DISABLED"){console.error("DELIVERY_ENDPOINT_HTTP="+r.status);process.exit(4)}
 process.stdout.write(delivery);
}catch{process.exit(5)}
') || {
 rc=$?
 case "$rc" in
  2) echo 'ADMIN_TOKEN_FORMAT_INVALID';;
  3) echo 'ADMIN_TOKEN_DOES_NOT_MATCH_EXISTING_REQUEST_TOKEN';;
  4) echo 'DELIVERY_ENDPOINT_REJECTED_OR_UNEXPECTED_STATUS';;
  5) echo 'DELIVERY_ENDPOINT_NETWORK_OR_RESPONSE_ERROR';;
  *) echo "DELIVERY_CHECK_EXIT_$rc";;
 esac
 echo 'Configuration unchanged'
 exit 1
}
unset admin
case "$token" in *[!0-9a-f]*|'') exit 1;; esac
test "${#token}" -eq 64
# Existing credential file is copied without printing any of its contents.
awk '!/^SHOP_BOT_DELIVERY_TOKEN=/' "$envfile" > "$tmp"
printf 'SHOP_BOT_DELIVERY_TOKEN=%s\n' "$token" >> "$tmp"
unset token
chmod 600 "$tmp"
git -C "$repo" show 0506eef0268de99672685d0a4494418b1e37f9ff:qq-shop/upgrade-v16.sh > "$upgrade"
mv "$tmp" "$envfile"
if ! sh "$upgrade"; then
 echo 'DELIVERY_TOKEN_CONFIGURED_BUT_CONTAINER_UPDATE_FAILED'
 exit 1
fi
docker exec "$name" node -e 'if(!/^[a-f0-9]{64}$/.test(process.env.SHOP_BOT_DELIVERY_TOKEN||"")||process.env.SHOP_PAYMENT_ENABLED!=="false"||process.env.SHOP_QQ_DELIVERY_ENABLED!=="false")process.exit(1)'
echo DELIVERY_TOKEN_READY_PAYMENT_DISABLED

#!/bin/sh
# Repair only the scoped monitoring credential; keep payment and fulfillment disabled.
set -eu
umask 077
repo=/opt/niuniu-qq-shop
name=niuniu-qq-shop
envfile=/etc/niuniu-qq-shop/runtime.env
test "$(id -u)" = 0
test -s "$envfile"
test "$(docker inspect -f '{{.State.Running}}' "$name")" = true
tmp=$(mktemp "$envfile.XXXXXX")
backup=$(mktemp "$envfile.backup.XXXXXX")
upgrade=$(mktemp)
cleanup(){ stty echo </dev/tty 2>/dev/null || true; unset admin monitor; rm -f "$tmp" "$upgrade" "$backup"; }
trap cleanup EXIT
trap 'exit 130' HUP INT TERM
printf 'Enter NEW administrator token (hidden): ' >/dev/tty
stty -echo </dev/tty
IFS= read -r admin </dev/tty
stty echo </dev/tty
printf '\n' >/dev/tty
monitor=$(printf '%s' "$admin" | docker exec -i "$name" node --input-type=module -e '
import {readFileSync} from "node:fs";
import {createHmac,timingSafeEqual} from "node:crypto";
const admin=readFileSync(0,"utf8").trim();
if(!/^[A-Za-z0-9_-]{32,128}$/.test(admin))throw Error("ADMIN_FORMAT_INVALID");
const derive=s=>createHmac("sha256",admin).update(s).digest("hex");
const existing=process.env.SHOP_BOT_REQUEST_TOKEN||"";
const expected=derive("niuniu-shop-bot-requests-v1");
if(existing.length!==expected.length||!timingSafeEqual(Buffer.from(existing),Buffer.from(expected)))throw Error("ADMIN_TOKEN_MISMATCH");
const monitor=derive("niuniu-shop-runtime-report-v1");
const r=await fetch("https://niuniu-qq-shop-admin.roycej132.workers.dev/bot/runtime-report",{method:"POST",headers:{Authorization:"Bearer "+monitor,"Content-Type":"application/json"},body:JSON.stringify({mode:"invalid-probe",state:"invalid-probe"}),redirect:"error",signal:AbortSignal.timeout(15000)});
if(r.status!==400)throw Error("MONITOR_SCOPE_HTTP_"+r.status);
process.stdout.write(monitor);
') || { echo MONITOR_CHECK_FAILED_CONFIGURATION_UNCHANGED; exit 1; }
unset admin
case "$monitor" in *[!0-9a-f]*|'') exit 1;; esac
test "${#monitor}" -eq 64
cp "$envfile" "$backup"
awk '!/^SHOP_BOT_MONITOR_TOKEN=/' "$envfile" > "$tmp"
printf 'SHOP_BOT_MONITOR_TOKEN=%s\n' "$monitor" >> "$tmp"
unset monitor
chmod 600 "$tmp"
git -C "$repo" show origin/niuniu-qq-shop:qq-shop/upgrade-monitor-v16.sh > "$upgrade"
mv "$tmp" "$envfile"
if ! sh "$upgrade"; then cp "$backup" "$envfile"; echo MONITOR_REPAIR_UPDATE_FAILED; exit 1; fi
git -C "$repo" show origin/niuniu-qq-shop:qq-shop/check-runtime-scopes.mjs | docker exec -i "$name" node --input-type=module
echo MONITOR_CONFIGURATION_UPDATED_PAYMENT_DISABLED

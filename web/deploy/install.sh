#!/usr/bin/env bash
# Installs or updates the Device Control web console on cdm.convrse.ai.
#
#   sudo bash install.sh cdc-web-<version>.tar.gz
#
# Each release goes into /opt/cdc-web/releases/<version>; /opt/cdc-web/current
# points at the live one. To roll back, point it at the previous release and
# run: sudo systemctl restart cdc-web
set -euo pipefail

PACKAGE="${1:?usage: sudo bash install.sh cdc-web-<version>.tar.gz}"
BASE=/opt/cdc-web
ENV_FILE=/etc/cdc-web/cdc-web.env
DATA=/var/lib/cdc-web
SNIPPET=/etc/nginx/snippets/cdc-web.conf
SITE=$(readlink -f /etc/nginx/sites-enabled/cdm)
RUN_AS=ubuntu
KEEP_RELEASES=3

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
[ -x /home/ubuntu/bin/adb ] || { echo "/home/ubuntu/bin/adb is missing." >&2; exit 1; }

version=$(basename "$PACKAGE" .tar.gz)
version=${version#cdc-web-}
release="$BASE/releases/$version"
echo "==> Release $version"
mkdir -p "$BASE/releases" "$BASE/shared" "$DATA" "$(dirname "$ENV_FILE")"
rm -rf "$release"
mkdir -p "$release"
tar -xzf "$PACKAGE" -C "$release"
[ -f "$release/web/client/dist/index.html" ] || { echo "Package has no built client." >&2; exit 1; }

echo "==> Python environment"
if ! python3 -c "import ensurepip" 2>/dev/null; then
    apt-get install -y -qq python3-venv >/dev/null
fi
if [ ! -x "$BASE/venv/bin/pip" ]; then
    rm -rf "$BASE/venv"
    python3 -m venv "$BASE/venv"
fi
"$BASE/venv/bin/pip" install --quiet --upgrade pip
"$BASE/venv/bin/pip" install --quiet -r "$release/web/requirements.txt"

echo "==> Mirroring server"
install -m 0644 "$release/web/deploy/assets/scrcpy-server" "$BASE/shared/scrcpy-server"

echo "==> Settings"
if [ ! -f "$ENV_FILE" ]; then
    link_key=$(python3 -c "import secrets; print(secrets.token_urlsafe(32))")
    cookie_secret=$(python3 -c "import secrets; print(secrets.token_hex(32))")
    umask 077
    cat > "$ENV_FILE" <<EOF
CDC_WEB_MODE=gateway
CDC_WEB_AUTH=link
CDC_WEB_LINK_KEY=$link_key
CDC_WEB_SECRET=$cookie_secret
CDC_WEB_DATA=$DATA
CDC_ADB=/home/ubuntu/bin/adb
CDC_SCRCPY_SERVER=$BASE/shared/scrcpy-server
EOF
    umask 022
    echo "    Created $ENV_FILE with a new private link."
fi
chmod 600 "$ENV_FILE"
chown "$RUN_AS:$RUN_AS" "$DATA"
setting() { grep "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2-; }
auth=$(setting CDC_WEB_AUTH)
key=$(setting CDC_WEB_LINK_KEY)
case "$auth" in
    link)
        [ ${#key} -ge 32 ] || { echo "CDC_WEB_LINK_KEY in $ENV_FILE is too short." >&2; exit 1; }
        path="/control/$key/"
        link_header="proxy_set_header X-CDC-Link $key;"
        ;;
    password)
        [ -n "$(setting CDC_WEB_PASSWORD)" ] || { echo "Set CDC_WEB_PASSWORD in $ENV_FILE." >&2; exit 1; }
        path=$(setting CDC_WEB_PATH)
        path=${path:-/console/}
        link_header=""
        ;;
    *) echo "CDC_WEB_AUTH in $ENV_FILE must be link or password." >&2; exit 1 ;;
esac
case "$path" in /*/) ;; *) echo "CDC_WEB_PATH must start and end with /." >&2; exit 1 ;; esac

echo "==> Service"
install -m 0644 "$release/web/deploy/cdc-web.service" /etc/systemd/system/cdc-web.service
systemctl daemon-reload
ln -sfn "$release" "$BASE/current"
systemctl enable --quiet cdc-web
systemctl restart cdc-web

echo "==> nginx"
backup="$SITE.before-cdc-web.$(date +%Y%m%d%H%M%S)"
cp -a "$SITE" "$backup"
sed -e "s|@PATH_NO_SLASH@|${path%/}|g" -e "s|@PATH@|$path|g" -e "s|@LINK_HEADER@|$link_header|g" \
    "$release/web/deploy/nginx-cdc-web.conf" > "$SNIPPET.new"
[ -f "$SNIPPET" ] && cp -a "$SNIPPET" "$SNIPPET.previous"
mv "$SNIPPET.new" "$SNIPPET"
chmod 600 "$SNIPPET"
if ! grep -q 'include snippets/cdc-web.conf;' "$SITE"; then
    # Inside the HTTPS server block, just before its listen line.
    sed -i '0,/^\s*listen 443 ssl;/s//    include snippets\/cdc-web.conf;\n\n&/' "$SITE"
fi
if nginx -t 2>/tmp/cdc-web-nginx-test; then
    systemctl reload nginx
    rm -f "$SNIPPET.previous"
else
    cat /tmp/cdc-web-nginx-test >&2
    echo "nginx rejected the change; restoring the previous configuration." >&2
    cp -a "$backup" "$SITE"
    if [ -f "$SNIPPET.previous" ]; then mv "$SNIPPET.previous" "$SNIPPET"; else rm -f "$SNIPPET"; fi
    exit 1
fi

echo "==> Checks"
local_check() { curl -s -o /dev/null -w '%{http_code}' -H "X-CDC-Link: $key" http://127.0.0.1:8765/login; }
for _ in $(seq 1 20); do
    case "$(local_check)" in 200|307) break ;; esac
    sleep 1
done
case "$(local_check)" in 200|307) ;; *) journalctl -u cdc-web -n 40 --no-pager >&2; exit 1 ;; esac
if [ "$auth" = link ]; then
    status=$(curl -s -o /dev/null -w '%{http_code}' "https://cdm.convrse.ai$path")
    [ "$status" = "200" ] || { echo "https check returned $status" >&2; exit 1; }
    blocked=$(curl -s -o /dev/null -w '%{http_code}' -H "X-CDC-Link: wrong" http://127.0.0.1:8765/)
    [ "$blocked" = "404" ] || { echo "The console answered without the key ($blocked)." >&2; exit 1; }
else
    status=$(curl -s -o /dev/null -w '%{http_code}' "https://cdm.convrse.ai${path}login")
    [ "$status" = "200" ] || { echo "https sign-in page returned $status" >&2; exit 1; }
    gated=$(curl -s -o /dev/null -w '%{http_code}' "https://cdm.convrse.ai$path")
    [ "$gated" = "307" ] || { echo "The console opened without signing in ($gated)." >&2; exit 1; }
fi

echo "==> Old releases"
ls -1dt "$BASE"/releases/* | tail -n +$((KEEP_RELEASES + 1)) | xargs -r rm -rf

echo
echo "Done. The console is at https://cdm.convrse.ai$path"

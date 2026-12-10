#!/bin/bash
# Builds Whiteboard and ships it to the server, then restarts it.
#
#   deploy/deploy.sh [<host>]
#
# <host> is the server's IP.  Without it, the script asks AWS for the address
# of the static IP `whiteboard-ip`, with the AWS profile `whiteboard` unless
# AWS_PROFILE names another.  The site's address defaults to the IP's sslip.io
# name, such as 3-91-20-14.sslip.io.  Set SITE_ADDRESS to use a real domain
# instead, and SSH_KEY if the key isn't ~/.ssh/id_ed25519.
set -euo pipefail

if [ $# -gt 1 ]; then
  echo "Usage: $0 [<host>]" >&2
  exit 1
fi

if [ $# -eq 1 ]; then
  HOST=$1
else
  echo "Looking up the static IP…"
  HOST=$(AWS_PROFILE=${AWS_PROFILE:-whiteboard} aws lightsail get-static-ip \
    --static-ip-name whiteboard-ip --query staticIp.ipAddress --output text) || {
    echo "Couldn't look up the static IP.  Sign in with" >&2
    echo "'aws login --profile whiteboard', or pass the IP." >&2
    exit 1
  }
  echo "Deploying to $HOST."
fi

SITE_ADDRESS=${SITE_ADDRESS:-${HOST//./-}.sslip.io}
SSH_KEY=${SSH_KEY:-$HOME/.ssh/id_ed25519}
REMOTE=ubuntu@$HOST
APP_DIR=/opt/whiteboard

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SSH=(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=accept-new)

cd "$ROOT"

# Build the backend and the frontend into backend/dist.
for project in backend frontend; do
  if [ ! -d "$project/node_modules" ]; then
    npm ci --prefix "$project"
  fi
done
npm run build

# The first deploy may come while the instance is still running provision.sh.
# `cloud-init status` fails on mere warnings, so check for Node and Caddy too.
echo "Waiting for the server to be ready…"
"${SSH[@]}" "$REMOTE" 'cloud-init status --wait > /dev/null || true
  command -v node caddy > /dev/null || {
    echo "provision.sh did not finish.  See /var/log/cloud-init-output.log." >&2
    exit 1
  }'

# Copy the app and its configuration.
RSYNC=(rsync -az -e "${SSH[*]}")
"${RSYNC[@]}" --delete backend/dist/ "$REMOTE:$APP_DIR/dist/"
"${RSYNC[@]}" --delete backend/migrations/ "$REMOTE:$APP_DIR/migrations/"
"${RSYNC[@]}" backend/package.json backend/package-lock.json "$REMOTE:$APP_DIR/"
"${RSYNC[@]}" --delete deploy/ "$REMOTE:$APP_DIR/deploy/"

# Install the production dependencies, the unit and the Caddyfile, then
# restart the server and reload Caddy.
"${SSH[@]}" "$REMOTE" bash -s -- "$APP_DIR" "$SITE_ADDRESS" <<'REMOTE_SCRIPT'
set -euo pipefail
APP_DIR=$1
SITE_ADDRESS=$2

cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund

sudo install -m 644 deploy/whiteboard.service /etc/systemd/system/whiteboard.service
sudo systemctl daemon-reload
sudo systemctl enable whiteboard
sudo systemctl restart whiteboard

sed "s/__SITE_ADDRESS__/$SITE_ADDRESS/" deploy/Caddyfile > /tmp/Caddyfile
caddy validate --config /tmp/Caddyfile --adapter caddyfile > /dev/null
sudo install -m 644 /tmp/Caddyfile /etc/caddy/Caddyfile
rm /tmp/Caddyfile
sudo systemctl reload caddy
REMOTE_SCRIPT

# Caddy may need a few seconds to get its certificate on the first deploy.
echo "Checking https://$SITE_ADDRESS/api/health…"
curl -fsS --retry 15 --retry-all-errors --retry-delay 2 "https://$SITE_ADDRESS/api/health"
echo
echo "Deployed to https://$SITE_ADDRESS"

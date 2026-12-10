#!/bin/sh
# Prepares a new Ubuntu 24.04 Lightsail instance for Whiteboard.  Lightsail
# runs it once, as root, when the instance is created (`--user-data`).
# It installs Node and Caddy and creates the app's user and folder.
# `deploy.sh` installs the app, its systemd unit and the Caddyfile.
#
# Lightsail puts its own `#!/bin/sh` script in front of the user data, so this
# runs in `sh` whatever its first line says, and must not use Bash features.
set -eux

export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get install -y ca-certificates curl gnupg debian-keyring debian-archive-keyring apt-transport-https

# Node 24, from NodeSource.  The app needs at least 24.15.
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs

# Caddy, from its official repository.  Until the first deploy, it serves its
# default page on port 80.
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key |
  gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  -o /etc/apt/sources.list.d/caddy-stable.list
chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy

# The server runs as `whiteboard`, which can read the app but not change it.
# The SSH user, `ubuntu`, owns the app's folder, so deploys need no sudo to
# copy files.  The database lives in /var/lib/whiteboard, which the systemd
# unit creates.
useradd --system --no-create-home --shell /usr/sbin/nologin whiteboard
install -d -o ubuntu -g ubuntu -m 755 /opt/whiteboard

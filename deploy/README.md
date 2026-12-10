# Deploying Whiteboard

Whiteboard runs on one Amazon Lightsail instance. The app must be a single
process, because live changes keep their sockets in memory, and it needs a
persistent disk for its SQLite file.

```
Browser ──HTTPS/WSS──▶ Lightsail instance (Ubuntu 24.04, static IP)
                        ├─ Caddy :80/:443  (TLS, reverse proxy)
                        └─ node dist/index.js :3000  (systemd unit "whiteboard")
                              └─ /var/lib/whiteboard/whiteboard.db
```

Until there's a domain, the site's address is the static IP's
[sslip.io](https://sslip.io) name: for the IP `3.91.20.14`, it's
`https://3-91-20-14.sslip.io`. sslip.io resolves that name to the IP, and Caddy
gets a Let's Encrypt certificate for it.

It costs about $7 a month: the instance's fixed price. The static IP is free
while it's attached, and the price includes 2 TB of transfer.

## Files

| File                 | Purpose                                                            |
| -------------------- | ------------------------------------------------------------------ |
| `provision.sh`       | Runs once on a new instance: installs Node 24 and Caddy            |
| `deploy.sh`          | Builds the app, copies it to the server and restarts it            |
| `whiteboard.service` | The systemd unit. `deploy.sh` installs it                          |
| `Caddyfile`          | Caddy's configuration. `deploy.sh` fills in the address            |

## Requirements

- The latest AWS CLI v2. To update an install from AWS's macOS package, run the
  package again:

  ```sh
  curl -o /tmp/AWSCLIV2.pkg https://awscli.amazonaws.com/AWSCLIV2.pkg
  sudo installer -pkg /tmp/AWSCLIV2.pkg -target /
  ```

- The CLI signed in to the AWS account, with the profile `whiteboard`:

  ```sh
  aws login --profile whiteboard
  export AWS_PROFILE=whiteboard
  aws sts get-caller-identity
  ```

  Give `us-east-1` as the region. The last command shows the account.

  If the account uses IAM Identity Center, run `aws configure sso --profile
  whiteboard` instead.

- An SSH key. The commands below use `~/.ssh/id_ed25519`.

## Creating the server

Do this once. Run the commands from the root of the repository.

```sh
export AWS_PROFILE=whiteboard

aws lightsail import-key-pair --key-pair-name whiteboard-key \
  --public-key-base64 "$(cat ~/.ssh/id_ed25519.pub)"

aws lightsail create-instances --instance-names whiteboard \
  --availability-zone us-east-1a \
  --blueprint-id ubuntu_24_04 --bundle-id micro_3_0 \
  --key-pair-name whiteboard-key \
  --user-data file://deploy/provision.sh

aws lightsail allocate-static-ip --static-ip-name whiteboard-ip
aws lightsail attach-static-ip --static-ip-name whiteboard-ip \
  --instance-name whiteboard

aws lightsail put-instance-public-ports --instance-name whiteboard \
  --port-infos fromPort=22,toPort=22,protocol=tcp \
               fromPort=80,toPort=80,protocol=tcp \
               fromPort=443,toPort=443,protocol=tcp

aws lightsail get-static-ip --static-ip-name whiteboard-ip \
  --query staticIp.ipAddress --output text
```

The last command prints the static IP, which is the server's address for SSH.
Then deploy for the first time, as below.

## Deploying

```sh
deploy/deploy.sh
```

The script asks AWS for the address of the static IP `whiteboard-ip`, so it
needs you to be signed in (`aws login --profile whiteboard`). It uses the
profile `whiteboard` unless `AWS_PROFILE` names another. To skip the lookup,
pass the IP: `deploy/deploy.sh <static-ip>`.

The script installs the projects' dependencies if they're missing, runs
`npm run build`, and waits for `provision.sh` to finish on a new server. It
copies `backend/dist`, `backend/migrations`, `backend/package*.json` and this
folder to `/opt/whiteboard`, and runs `npm ci --omit=dev` there. It installs the
unit and the Caddyfile, restarts the app, reloads Caddy, and checks
`/api/health` over HTTPS. Restarting takes a few seconds, and open boards
reconnect on their own.

Set `SSH_KEY` if your key isn't `~/.ssh/id_ed25519`.

## On the server

```sh
ssh ubuntu@<static-ip>
journalctl -u whiteboard -f         # the app's logs
systemctl status whiteboard caddy
journalctl -u caddy                 # certificate problems show here
sudo cat /var/log/cloud-init-output.log   # what provision.sh printed
```

The database is `/var/lib/whiteboard/whiteboard.db`. It survives restarts and
deploys, but it isn't backed up. To take a copy while the app runs:

```sh
sudo sqlite3 /var/lib/whiteboard/whiteboard.db ".backup /tmp/backup.db"
```

(`sudo apt install sqlite3` first.)

## Using a real domain

Point the domain's `A` record at the static IP, then deploy with its name:

```sh
SITE_ADDRESS=whiteboard.example.com deploy/deploy.sh
```

Pass `SITE_ADDRESS` on every deploy from then on, or the address goes back to
sslip.io.

## Good to know

- There's no authentication. Anyone with the URL can view, edit and delete
  boards.
- sslip.io is a free third-party service. It's fine for a temporary address,
  but use a real domain for anything that needs to last.
- To remove everything:
  `aws lightsail delete-instance --instance-name whiteboard` and
  `aws lightsail release-static-ip --static-ip-name whiteboard-ip`.

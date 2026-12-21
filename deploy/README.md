# Deploying Hoard

Hoard ships as a Docker image only: one compiled executable plus aria2.

## Start

```sh
docker build -t hoard:latest .          # from the repository root
cd deploy
cp .env.example .env                    # set HOARD_SECRET
mkdir -p data downloads
sudo chown 1000:1000 data downloads     # the container runs as uid 1000
docker compose up -d
```

If `.env` sets `HOARD_DATA` or `HOARD_DOWNLOADS` to other folders, create those and
`chown` them to uid 1000 instead of `data` and `downloads`.

On another machine, copy `compose.yaml` and `.env` there, build or load the image
on it, and set `HOARD_DATA` and `HOARD_DOWNLOADS` to folders owned by uid 1000.

## Make a key for the extension

```sh
docker compose exec hoard hoard key create laptop --scope jobs:add --scope jobs:read
```

The secret is printed once. `hoard key list` and `hoard key revoke <name>`
manage keys.

## Behind a reverse proxy

Hoard serves plain HTTP. Whether to put TLS in front of it is your choice; over
plain http the key and cookies cross the network unencrypted, so keep that to a
network you trust.

If a proxy sits in front, keep progress events flowing. For nginx:

```nginx
proxy_buffering off;
proxy_read_timeout 1h;
```

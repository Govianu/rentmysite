#!/usr/bin/env bash
# One command to update everything on the VPS:  bash /backup/nodejsfiles/rentmysite-app/update.sh
# Pulls the latest code, installs packages only when they changed, rebuilds the RentMySite website,
# and restarts the website and the Govianu Hub (employee dashboard, WhatsApp & calls).
set -e
cd "$(dirname "$0")"
before=$(git rev-parse HEAD)
git pull --ff-only origin main
after=$(git rev-parse HEAD)
if [ "$before" = "$after" ]; then echo "Already up to date – restarting anyway."; fi
changed=$(git diff --name-only "$before" "$after" || true)
if echo "$changed" | grep -q '^package-lock.json$'; then echo "Installing website packages…"; npm ci --omit=dev; fi
if echo "$changed" | grep -q '^govianu-hub/package-lock.json$'; then echo "Installing hub packages…"; (cd govianu-hub && npm ci --omit=dev); fi
BUILD_OUT=/home/rentsite/public_html npm run build
pm2 restart rentmysite govianu-hub
pm2 status rentmysite govianu-hub
echo "Done: $(git log -1 --format='%h %s' | cut -c1-90)"

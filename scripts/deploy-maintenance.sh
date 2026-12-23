#!/bin/sh
# Replaces the deployed site with the static maintenance page. Settings come from .env.deploy.local (not committed).
set -eu
cd "$(dirname "$0")/.."
[ -f .env.deploy.local ] || { echo "Create .env.deploy.local from .env.deploy.example" >&2; exit 1; }
. ./.env.deploy.local
: "${DEPLOY_TARGET:?}"
rsync -rlvz --delete --chmod=Dg+s,ug+rwX,o+rX -e "ssh -T" maintenance/ "$DEPLOY_TARGET"

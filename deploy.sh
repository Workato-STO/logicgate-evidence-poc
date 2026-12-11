#!/bin/zsh
# Build the image, push it to the DigitalOcean registry and create or update the App Platform app.
#   ./deploy.sh v1        Secrets come from .env (Workato) and .env.cloud (sign-in); neither is in the image or in git.
set -euo pipefail
cd "$(dirname "$0")"
TAG=logicgate-hub-${1:?usage: ./deploy.sh v<N>}
NAME=logicgate-risk-cloud
if [[ ! -f .env.cloud ]]; then umask 077; print "APP_USER=logicgate\nAPP_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)\nSESSION_SECRET=$(openssl rand -hex 32)" > .env.cloud; fi
# DO_REGISTRY (the container registry's name) is read from .env.cloud.
export DO_REGISTRY=${DO_REGISTRY:-$(grep '^DO_REGISTRY=' .env.cloud | cut -d= -f2)}; : ${DO_REGISTRY:?set DO_REGISTRY in .env.cloud}
IMG=registry.digitalocean.com/$DO_REGISTRY/portal:$TAG
doctl registry login >/dev/null
docker buildx build --platform linux/amd64 -t $IMG --push .
APP=$(doctl apps list --format ID,Spec.Name --no-header | awk -v n=$NAME '$2==n{print $1}')
ORIGIN=""; [[ -n $APP ]] && ORIGIN=$(doctl apps get $APP --format DefaultIngress --no-header)
SPEC=$(mktemp); trap 'rm -f $SPEC' EXIT
python3 - "$TAG" "$NAME" "$ORIGIN" > $SPEC <<'PY'
import sys, json, base64
import os
tag, name, origin = sys.argv[1:4]
env = {}
for f in ('.env', '.env.cloud'):
    for l in open(f):
        if '=' in l and not l.startswith('#'): k, v = l.rstrip('\n').split('=', 1); env[k] = v
env.pop('PORT', None); env.pop('DO_REGISTRY', None); env['WORKATO_EMBED_ORIGIN'] = origin or 'https://pending.invalid'
env['JWT_PRIVATE_KEY_B64'] = base64.b64encode(open('keys/jwt_private.pem', 'rb').read()).decode()
secret = lambda k: any(x in k for x in ('TOKEN', 'KEY', 'PASSWORD', 'SECRET'))
print(json.dumps({'name': name, 'region': 'nyc', 'services': [{'name': 'web', 'http_port': 8080, 'instance_count': 1, 'instance_size_slug': 'basic-xs',
  'image': {'registry_type': 'DOCR', 'registry': os.environ['DO_REGISTRY'], 'repository': 'portal', 'tag': tag}, 'health_check': {'http_path': '/healthz'},
  'envs': [{'key': k, 'value': v, 'scope': 'RUN_TIME', **({'type': 'SECRET'} if secret(k) else {})} for k, v in env.items()]}],
  'ingress': {'rules': [{'component': {'name': 'web'}, 'match': {'path': {'prefix': '/'}}}]}}))
PY
if [[ -z $APP ]]; then doctl apps create --spec $SPEC --format ID,DefaultIngress --wait; else doctl apps update $APP --spec $SPEC --format ID,DefaultIngress --wait; fi

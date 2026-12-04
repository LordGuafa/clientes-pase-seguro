#!/usr/bin/env bash
set -euo pipefail

vm_host=20.80.12.206
vm_gateway_port=8080
vm=azureuser@$vm_host
key_file=${PASE_SEGURO_SSH_KEY:-".local-ssh/vm-paseseguro_key.pem"}
tunnel_port=${PASE_SEGURO_TUNNEL_PORT:-18081}
frontend_port=${PASE_SEGURO_FRONTEND_PORT:-5194}

if [[ ! -r "$key_file" ]]; then
  printf 'Indica la ruta de la clave SSH con PASE_SEGURO_SSH_KEY.\n' >&2
  exit 1
fi

session_dir=$(mktemp -d)
control_socket="$session_dir/ssh"
clean_up() {
  ssh -S "$control_socket" -O exit "$vm" >/dev/null 2>&1 || true
  rm -f -- "$session_dir/key" "$control_socket"
  rmdir "$session_dir"
}
trap clean_up EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

install -m 600 "$key_file" "$session_dir/key"
ssh -fNT -M -S "$control_socket" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=10 \
  -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -o StrictHostKeyChecking=accept-new \
  -i "$session_dir/key" -L "127.0.0.1:$tunnel_port:127.0.0.1:$vm_gateway_port" "$vm"
rm -f -- "$session_dir/key"

demo_token=$(ssh -S "$control_socket" -T "$vm" 'python3 -' <<'PY_REMOTE'
import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

keys = {"CLIENT_ID_DEMO", "CLIENT_SECRET_DEMO"}
config = {}
for line in (Path.home() / "pase-seguro.env").read_text().splitlines():
    name, separator, value = line.partition("=")
    if separator and name.strip() in keys:
        config[name.strip()] = value.strip().strip('"').strip("'")

secret = config.get("CLIENT_SECRET_DEMO")
if not secret:
    raise SystemExit("Falta la credencial del cliente demo en la VM.")

data = urlencode({
    "grant_type": "client_credentials",
    "client_id": config.get("CLIENT_ID_DEMO") or "demo",
    "client_secret": secret,
}).encode()
try:
    with urlopen(Request("http://127.0.0.1:8080/token", data=data), timeout=10) as response:
        token = json.load(response).get("access_token")
except HTTPError as error:
    raise SystemExit(f"KrakenD devolvió HTTP {error.code} al pedir el token de demo.")

if not isinstance(token, str) or not token:
    raise SystemExit("KrakenD no devolvió un token de demo.")
print(token)
PY_REMOTE
)

printf 'Usando el gateway de Azure en %s:%s mediante SSH.\n' "$vm_host" "$vm_gateway_port"
PASE_SEGURO_GATEWAY_ENABLED=true \
PASE_SEGURO_GATEWAY_REMOTE_ORIGIN="http://$vm_host:$vm_gateway_port" \
PASE_SEGURO_GATEWAY_URL="http://127.0.0.1:$tunnel_port" \
PASE_SEGURO_GATEWAY_TOKEN="$demo_token" \
  npm run dev -- --host 127.0.0.1 --port "$frontend_port" --strictPort

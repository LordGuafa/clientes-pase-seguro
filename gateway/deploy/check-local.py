import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import uuid4


env = dict(line.split("=", 1) for line in Path(__file__).with_name(".env.local")
           .read_text(encoding="utf-8").splitlines() if line and not line.startswith("#"))
base = f"http://127.0.0.1:{env.get('GATEWAY_PORT', '8080')}"


def call(method, path, expected, body=None, token=None, form=False):
    headers = {}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
        data = (urlencode(body) if form else json.dumps(body)).encode()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        response = urlopen(Request(base + path, data=data, headers=headers, method=method), timeout=15)
    except HTTPError as error:
        response = error
    with response:
        payload = response.read()
        if response.code != expected:
            detail = "" if path == "/token" else payload.decode(errors="replace")
            raise RuntimeError(f"{method} {path}: esperado {expected}, recibido {response.code} {detail}")
    print(f"{method} {path}: {expected}")
    return json.loads(payload) if payload and 200 <= expected < 300 else None


def token_for(client):
    return call("POST", "/token", 200, {
        "grant_type": "client_credentials",
        "client_id": client,
        "client_secret": env[f"CLIENT_SECRET_{client.upper()}"],
    }, form=True)["access_token"]


call("GET", "/eventos", 401)
compras = token_for("compras")
call("PATCH", f"/boletas/{uuid4()}/propietario", 403, {}, compras)
demo = token_for("demo")
call("GET", "/eventos", 200, token=demo)
reserva = call("POST", "/compras/reservar", 201, {
    "eventoId": "evt-1", "compradorId": f"local-{uuid4()}", "cantidad": 1,
}, demo)
confirmada = call("POST", f"/compras/{reserva['id']}/confirmar", 200, {
    "referenciaPago": "prueba-local",
}, demo)
boleta = confirmada["boletas"][0]
assert boleta["codigoQr"]
estado = call("GET", f"/boletas/{boleta['codigo']}/estado-acceso", 200, token=compras)
assert estado["ingreso"] is False
acceso = token_for("acceso")
call("GET", f"/boletas/{boleta['codigo']}", 200, token=acceso)

evento = f"qr-local-{uuid4()}"
call("POST", "/eventos", 201, {
    "id": evento, "nombre": "Prueba local de QR", "recinto": "Local",
    "fecha_hora": (datetime.now(timezone.utc) + timedelta(seconds=15)).isoformat(),
    "aforo": 2, "precio_base": 80000,
}, demo)
reserva = call("POST", "/compras/reservar", 201, {
    "eventoId": evento, "compradorId": f"qr-{uuid4()}", "cantidad": 1,
}, demo)
compra = call("POST", f"/compras/{reserva['id']}/confirmar", 200, {
    "referenciaPago": "qr-local",
}, demo)
qr = {"codigoQr": compra["boletas"][0]["codigoQr"], "puerta": "A", "eventoId": evento}
call("POST", "/accesos/validar", 200, qr, demo)
call("POST", "/accesos/validar", 409, qr, demo)

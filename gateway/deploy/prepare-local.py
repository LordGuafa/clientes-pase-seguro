from pathlib import Path
from secrets import token_hex


deploy = Path(__file__).resolve().parent
env = deploy / ".env.local"
if not env.exists():
    values = {
        "POSTGRES_DB": "eventos_boletas",
        "POSTGRES_USER": "pase_seguro",
        "CLIENT_ID_COMPRAS": "compras",
        "CLIENT_ID_ACCESO": "acceso",
        "TICKETMASTER_API_KEY": "",
        "TICKETMASTER_EVENTOS": "{}",
        "JWT_JWK_URL": "http://identity:8080/realms/pase-seguro/protocol/openid-connect/certs",
        "JWT_ISSUER": "http://identity:8080/realms/pase-seguro",
        "JWT_AUDIENCE": "pase-seguro",
        "JWT_ALLOW_HTTP_JWK": "true",
    }
    for name in ("POSTGRES_PASSWORD", "GATEWAY_SECRET", "QR_SECRET",
                 "CLIENT_SECRET_COMPRAS", "CLIENT_SECRET_ACCESO", "CLIENT_SECRET_DEMO"):
        values[name] = token_hex(24)
    with env.open("x", encoding="utf-8") as output:
        output.writelines(f"{name}={value}\n" for name, value in values.items())

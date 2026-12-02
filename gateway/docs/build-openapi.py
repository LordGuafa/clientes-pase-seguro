"""Build the public gateway contract from the services and KrakenD routes."""

import json
import re
import sys
from pathlib import Path

import yaml


DOCS = Path(__file__).resolve().parent
ROOT = DOCS.parents[1]
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "options", "head", "trace"}


def normalize(value, namespace):
    if isinstance(value, list):
        return [normalize(item, namespace) for item in value]
    if not isinstance(value, dict):
        return value
    result = {key: normalize(item, namespace) for key, item in value.items()}
    if result.get("$ref", "").startswith("#/components/"):
        prefix, group, name = result["$ref"].rsplit("/", 2)
        result["$ref"] = f"{prefix}/{group}/{namespace}_{name}"
    if result.pop("nullable", False) and isinstance(result.get("type"), str):
        result["type"] = [result["type"], "null"]
    return result


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def main(eventos_path):
    routes = (ROOT / "gateway/krakend.json").read_text(encoding="utf-8")
    rendered = re.sub(r'"{{[^{}]+}}"|{{[^{}]+}}', '"fixture"', routes)
    gateway = json.loads(rendered)
    data = [
        ("Eventos", "Eventos y boletas", read_json(eventos_path)),
        ("Compras", "Compras", read_json(ROOT / "Eventos y boletas/mid-compras/openapi.json")),
    ]
    acceso = ROOT / "Acceso y reventa/openapi"
    for prefix, name, filename in [
        ("CrudAcceso", "Accesos y reventas", "crud-accesos-reventas.yaml"),
        ("MidAcceso", "Ingreso y QR", "mid-acceso-reventa.yaml"),
    ]:
        data.append((prefix, name, yaml.safe_load((acceso / filename).read_text(encoding="utf-8"))))

    operations = {}
    components = {"securitySchemes": {
        "ClientCredentials": {"type": "oauth2", "flows": {
            "clientCredentials": {"tokenUrl": "/token", "scopes": {}}
        }},
        "Bearer": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"},
    }}
    for prefix, tag, source in data:
        for group, entries in source.get("components", {}).items():
            if group not in {"schemas", "responses", "parameters", "requestBodies", "headers", "examples"}:
                continue
            components.setdefault(group, {}).update({
                f"{prefix}_{name}": normalize(value, prefix) for name, value in entries.items()
            })
        for path, item in source["paths"].items():
            for method, operation in item.items():
                if method in HTTP_METHODS:
                    operations[path, method] = (tag, normalize(operation, prefix))

    paths = {}
    for route in gateway["endpoints"]:
        path, method = route["endpoint"], route["method"].lower()
        if path == "/token" or path == "/docs" or path.startswith("/docs/"):
            continue
        tag, operation = operations[path, method]
        roles = route["extra_config"]["auth/validator"]["roles"]
        role_list = " o ".join(f"`{role}`" for role in roles)
        operation["description"] = (
            operation.get("description", "").rstrip() + f"\n\n**Permiso en KrakenD:** {role_list}."
        ).strip()
        operation["tags"] = [tag]
        operation["security"] = [{"ClientCredentials": []}, {"Bearer": []}]
        operation["parameters"] = [
            parameter for parameter in operation.get("parameters", [])
            if not (parameter.get("in") == "header" and parameter.get("name", "").lower() == "x-gateway-secret")
        ]
        operation["responses"]["401"] = {"description": "JWT ausente, inválido o vencido."}
        forbidden = operation["responses"].get("403")
        if forbidden and "$ref" not in forbidden:
            forbidden["description"] += " KrakenD también devuelve 403 cuando falta un permiso."
        else:
            operation["responses"]["403"] = {"description": "El token no tiene permiso para esta ruta."}
        paths.setdefault(path, {})[method] = operation

    paths["/token"] = {"post": {
        "tags": ["Autenticación"],
        "operationId": "emitirToken",
        "summary": "Solicitar un token de servicio",
        "description": "Intercambia las credenciales de un cliente OAuth por un JWT de corta duración.",
        "security": [],
        "requestBody": {"required": True, "content": {"application/x-www-form-urlencoded": {
            "schema": {"type": "object", "required": ["grant_type", "client_id", "client_secret"],
                       "properties": {
                           "grant_type": {"type": "string", "const": "client_credentials",
                                          "default": "client_credentials"},
                           "client_id": {"type": "string", "example": "demo"},
                           "client_secret": {"type": "string", "format": "password", "writeOnly": True}
                       }}
        }}},
        "responses": {
            "200": {"description": "Token emitido por el proveedor.", "content": {"application/json": {
                "schema": {"type": "object", "required": ["access_token", "token_type", "expires_in"],
                           "properties": {"access_token": {"type": "string"},
                                          "token_type": {"type": "string", "example": "Bearer"},
                                          "expires_in": {"type": "integer", "example": 300}}}
            }}},
            "400": {"description": "Solicitud OAuth inválida."},
            "401": {"description": "Credenciales de cliente rechazadas."}
        },
    }}
    paths["/__health"] = {"get": {
        "tags": ["Estado"],
        "operationId": "consultarEstadoGateway",
        "summary": "Comprobar que KrakenD está disponible",
        "description": "Comprueba el proceso de KrakenD. La disponibilidad de cada backend se verifica por separado.",
        "security": [],
        "responses": {"200": {"description": "El gateway está disponible."}},
    }}
    spec = {
        "openapi": "3.1.0",
        "info": {
            "title": "Pase Seguro",
            "version": "1.0.0",
            "description": (
                "Referencia HTTP del gateway de eventos, boletas, compras y control de ingreso.\n\n"
                "### Autenticación\n"
                "Usa OAuth 2.0 Client Credentials o pega un JWT válido en la opción Bearer. "
                "En local, el cliente `demo` utiliza `CLIENT_SECRET_DEMO` del archivo "
                "`gateway/deploy/.env.local`. En staging usa las credenciales asignadas a tu entorno.\n\n"
                "### Flujo de prueba\n"
                "1. Consulta eventos y elige uno activo.\n"
                "2. Reserva y confirma una compra. Conserva el `codigoQr`.\n"
                "3. Valida el QR el día del evento. El segundo ingreso con la misma boleta devuelve `409`.\n\n"
                "Las fechas se envían en ISO 8601 y los importes en pesos colombianos (COP)."
            ),
        },
        "servers": [{"url": "/", "description": "KrakenD del entorno actual"}],
        "tags": [{"name": tag} for tag in [
            "Autenticación", "Eventos y boletas", "Compras", "Ingreso y QR", "Accesos y reventas", "Estado",
        ]],
        "paths": paths,
        "components": components,
    }
    serialized = json.dumps(spec, indent=2, ensure_ascii=False)
    for group in components.keys() - {"securitySchemes"}:
        components[group] = {
            name: value for name, value in components[group].items()
            if f'"#/components/{group}/{name}"' in serialized
        }
    (DOCS / "openapi.json").write_text(json.dumps(spec, indent=2, ensure_ascii=False) + "\n",
                                     encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]))

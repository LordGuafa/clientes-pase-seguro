FROM nginx:1.28-alpine

ARG SCALAR_VERSION=1.69.2
RUN wget -qO /usr/share/nginx/html/scalar.js \
    "https://cdn.jsdelivr.net/npm/@scalar/api-reference@${SCALAR_VERSION}" \
    && test -s /usr/share/nginx/html/scalar.js

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html scalar-init.js openapi.json /usr/share/nginx/html/

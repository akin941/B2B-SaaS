# PgBouncer (ISC licence) from the Alpine distribution package, on a pinned Alpine base.
FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e

# build_extra_ca, when not empty, REPLACES the default CA bundle: it must be a complete bundle.
RUN --mount=type=secret,id=build_extra_ca \
  if [ -s /run/secrets/build_extra_ca ]; then export SSL_CERT_FILE=/run/secrets/build_extra_ca; fi; \
  apk add --no-cache pgbouncer=1.26.1-r0 && \
  addgroup -S pgbouncer && adduser -S -D -H -G pgbouncer pgbouncer

COPY pgbouncer.ini /etc/pgbouncer/pgbouncer.ini
COPY entrypoint.sh /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/bin/sh", "/usr/local/bin/entrypoint.sh"]

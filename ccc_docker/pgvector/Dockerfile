# pgvector on PostgreSQL 16 / Alpine, built here rather than pulled as
# pgvector/pgvector:pg16.
#
# Why: every upstream pgvector tag is Debian-based and scanned with 49
# HIGH/CRITICAL Debian CVEs that had no fix, plus 26 in /usr/local/bin/gosu
# (built upstream with an old Go stdlib). postgres:16-alpine has a clean OS
# layer, and gosu is only needed to drop root, which this image never runs as.
#
# Stays on PostgreSQL 16 so the major version matches the existing store.
# The base is pinned by digest; bump PG_IMAGE (tag + digest) to take a new
# minor, and PGVECTOR_VERSION + PGVECTOR_SHA256 together for a new pgvector.
ARG PG_IMAGE=postgres:16.15-alpine3.24@sha256:0cefaabd882e42bcb2a2f3dc56d3ce4770560ba62fd7f197f1a2e008fd5731ab

FROM ${PG_IMAGE} AS build
ARG PGVECTOR_VERSION=0.8.7
ARG PGVECTOR_SHA256=cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85
SHELL ["/bin/sh", "-eo", "pipefail", "-c"]
# OPTFLAGS="": no -march=native, so the image runs on any CPU of its arch, not
# just the build host's. with_llvm=no: skip JIT bitcode, which would tie the
# build to the clang version postgres was compiled with.
RUN apk add --no-cache build-base curl \
 && curl -sSfL -o /tmp/pgvector.tar.gz \
      "https://github.com/pgvector/pgvector/archive/refs/tags/v${PGVECTOR_VERSION}.tar.gz" \
 && echo "${PGVECTOR_SHA256}  /tmp/pgvector.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/pgvector.tar.gz -C /tmp \
 && make -C "/tmp/pgvector-${PGVECTOR_VERSION}" OPTFLAGS="" with_llvm=no \
 && make -C "/tmp/pgvector-${PGVECTOR_VERSION}" install with_llvm=no DESTDIR=/out

FROM ${PG_IMAGE}
COPY --from=build /out/ /
# The entrypoint only calls gosu when started as root; running as postgres
# (uid 70) means it is never needed, so do not ship it.
RUN rm /usr/local/bin/gosu
USER postgres

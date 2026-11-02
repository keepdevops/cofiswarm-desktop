FROM alpine:3.20

# Install Ansible and core system dependencies. docker-cli: Ansible's
# community.docker.docker connection drives the scan-linux containers through it.
RUN apk add --no-cache \
    ansible \
    bash \
    curl \
    docker-cli \
    git \
    jq \
    openssh-client \
    py3-pip

# pipefail: a failed download must fail the build, not pipe nothing into sh
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Install Syft (official install script; verifies release checksums)
RUN curl -sSfL https://raw.githubusercontent.com/anchore/syft/main/install.sh \
      | sh -s -- -b /usr/local/bin \
    && syft version

# Install Trivy (official install script)
RUN curl -sSfL https://raw.githubusercontent.com/aquasecurity/trivy/main/contrib/install.sh \
      | sh -s -- -b /usr/local/bin \
    && trivy --version

# Install Grype (official install script): matches C/C++ components by CPE,
# which Trivy cannot - the native SBOM is only scanned meaningfully by Grype
RUN curl -sSfL https://raw.githubusercontent.com/anchore/grype/main/install.sh \
      | sh -s -- -b /usr/local/bin \
    && grype version

WORKDIR /workspace

# Set default entrypoint to bash so we can execute commands easily
ENTRYPOINT ["/bin/bash"]


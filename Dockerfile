# ============================================================================
# TCS Agentic AI — MCP Server (API-only)
#
# The dashboard is a separate image (console/Dockerfile).
# This image contains only the Node.js MCP server: APIs + cluster operations.
# One image, two roles: control plane (MCP_MODE=control, management bundle)
# or per-cluster stateless data plane (MCP_MODE=spoke).
# ============================================================================

# Stage 1 — Install production dependencies
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
# --omit=dev: skip doc-generation tooling (exceljs/pptxgenjs/xlsx) not used at runtime
# --no-audit --no-fund: keep the build log clean (audit/funding notices are noise here)
RUN npm ci --omit=dev --no-audit --no-fund
COPY src/ src/

# Stage 1b — Template tools for "bring your own templates" (App Deployment Agent).
# Helm and Kustomize render customers' approved templates offline. Checksums are
# pinned; build with --build-arg TEMPLATE_TOOLS=false where the image cannot
# reach get.helm.sh / github.com (templates of those types then stay Proposed
# with "not installed in this image", OpenShift Templates still work).
FROM node:20-alpine AS tools
ARG TEMPLATE_TOOLS=true
ARG HELM_VERSION=3.16.4
ARG HELM_SHA256=fc307327959aa38ed8f9f7e66d45492bb022a66c3e5da6063958254b9767d179
ARG KUSTOMIZE_VERSION=5.5.0
ARG KUSTOMIZE_SHA256=6703a3a70a0c47cf0b37694030b54f1175a9dfeb17b3818b623ed58b9dbc2a77
RUN mkdir -p /tools && if [ "$TEMPLATE_TOOLS" = "true" ]; then \
      cd /tmp && \
      wget -q -O helm.tgz "https://get.helm.sh/helm-v${HELM_VERSION}-linux-amd64.tar.gz" && \
      echo "${HELM_SHA256}  helm.tgz" | sha256sum -c - && \
      tar -xzf helm.tgz && mv linux-amd64/helm /tools/helm && \
      wget -q -O kustomize.tgz "https://github.com/kubernetes-sigs/kustomize/releases/download/kustomize%2Fv${KUSTOMIZE_VERSION}/kustomize_v${KUSTOMIZE_VERSION}_linux_amd64.tar.gz" && \
      echo "${KUSTOMIZE_SHA256}  kustomize.tgz" | sha256sum -c - && \
      tar -xzf kustomize.tgz && mv kustomize /tools/kustomize && \
      chmod 0755 /tools/* && rm -rf /tmp/*; \
    fi

# Stage 2 — Final runtime image
FROM node:20-alpine
LABEL maintainer="TCS Agentic AI <tcs-agentic-ai@tcs.com>"
LABEL description="TCS Agentic AI — MCP Server (cluster operations)"

ARG BUILD_HASH=""
RUN addgroup -g 1001 -S appgroup && adduser -u 1001 -S appuser -G appgroup
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/src ./src
COPY --from=tools /tools/ /usr/local/bin/
COPY package.json .
USER 1001
ENV NODE_ENV=production
ENV BUILD_HASH=${BUILD_HASH}
EXPOSE 3000
CMD ["node", "src/index.js"]

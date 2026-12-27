FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
RUN apk add --no-cache brotli
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build && rm -f dist/CNAME && echo ok > dist/healthz

RUN find dist -type f \
      -regex '.*\.\(html\|js\|mjs\|css\|svg\|json\|wasm\|bcmap\|ttf\|bin\|webmanifest\)' \
      -print0 \
    | xargs -0 -n1 sh -c 'gzip -9 -k "$1" && brotli -q 11 -k "$1"' _

# epoch mtimes keep the /public layer digest identical for identical content
RUN find dist -exec touch -d @0 {} +

FROM ghcr.io/static-web-server/static-web-server:2@sha256:2c1a7c3e0feaea5859307403b74e1c575f3ec1499094fc077344173d11abaae2
LABEL org.opencontainers.image.source="https://github.com/glitchful-dev/pdf-utils"

COPY --from=build /src/dist /public
COPY sws.toml /sws.toml

USER 65534
EXPOSE 8080

CMD ["--config-file", "/sws.toml"]

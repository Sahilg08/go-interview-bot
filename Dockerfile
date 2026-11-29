FROM golang:1.24-alpine AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /bot .

FROM gcr.io/distroless/static-debian12
COPY --from=build /bot /bot
ENV DATA_DIR=/data
VOLUME ["/data"]
ENTRYPOINT ["/bot"]

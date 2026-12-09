FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY *.go ./
RUN CGO_ENABLED=0 go build -o /seller .

FROM alpine:3.21
COPY --from=build /seller /seller
EXPOSE 8090
ENTRYPOINT ["/seller"]

.PHONY: gate up down e2e

# No Docker needed.
gate:
	cd seller && go vet ./... && go test ./...

up:
	./network/up.sh

down:
	./network/down.sh

e2e: up
	./network/e2e.sh

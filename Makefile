.PHONY: gate install up down e2e agent

install:
	pnpm install --frozen-lockfile

# No Docker needed.
gate: install
	cd seller && go vet ./... && go test ./...
	pnpm --filter agent typecheck
	pnpm --filter agent test

up:
	./network/up.sh

down:
	./network/down.sh

e2e: up install
	./network/e2e.sh
	./network/e2e-agent.sh

# The agent's event server for the screen (needs ANTHROPIC_API_KEY in agent/.env.local).
agent: install
	pnpm --filter agent start

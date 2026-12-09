.PHONY: gate install up down e2e agent demo

install:
	pnpm install --frozen-lockfile

# No Docker needed.
gate: install
	cd seller && go vet ./... && go test ./...
	pnpm --filter agent typecheck
	pnpm --filter agent test
	pnpm --filter screen typecheck
	pnpm --filter screen test

up:
	./network/up.sh

down:
	./network/down.sh

e2e: up install
	./network/e2e.sh
	./network/e2e-agent.sh

# The agent's event server for the screen. With ANTHROPIC_API_KEY in
# agent/.env.local it asks the model; without one it runs the scripted path.
agent: install
	pnpm --filter agent start

# The whole demo: the network, the agent server and the screen
# (http://127.0.0.1:5173). Ctrl-C stops the agent and the screen; the network
# keeps running (make down stops it).
demo: up install
	@trap 'kill 0' INT TERM; \
	pnpm --filter agent start & \
	pnpm --filter screen dev & \
	wait

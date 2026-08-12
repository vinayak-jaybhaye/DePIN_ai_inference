.PHONY: help install lint format test demo clean

help:
	@echo "Available commands:"
	@echo "  make install - Install JS and Python dependencies (uses npm workspaces and uv)"
	@echo "  make lint    - Run JS and Python linters"
	@echo "  make format  - Run JS and Python formatters"
	@echo "  make test    - Run Smart Contract tests"
	@echo "  make demo    - Start the DePIN AI Inference demo"
	@echo "  make clean   - Remove all build artifacts and environments"

install:
	@echo "Installing JS dependencies via npm workspaces..."
	npm install
	@echo "Installing Python dependencies via uv..."
	uv sync
	@echo "All dependencies installed."

lint:
	npm run lint
	uv run ruff check relay/ worker/

format:
	npm run format
	uv run black relay/ worker/

test:
	npm run test

demo:
	./scripts/start-demo.sh

clean:
	rm -rf node_modules contracts/node_modules frontend/node_modules sdk/node_modules
	rm -rf .venv
	rm -rf contracts/artifacts contracts/cache frontend/dist sdk/dist

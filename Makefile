.PHONY: install build test check watch migrate deploy

COMMIT = $(shell git rev-parse HEAD)

install:
	cd api && bun install --frozen-lockfile
	cd web && bun install --frozen-lockfile && bunx playwright install chromium

build:
	cd web && bun run core && bun run build

test: build
	cargo fmt --all --check
	cargo clippy --workspace --locked --all-targets -- -D warnings
	cargo test --workspace --locked
	cd api && bun run typecheck && bun test
	cd web && bun run test

# Is a build from this source the same as the signed release? Run it on Linux x64: other systems make another core.
check:
	cd web && bun scripts/release.ts check

# Is the live website the same as the signed release?
watch:
	cd web && bun scripts/release.ts watch

# Changes the production database. Run it before a deploy that needs it.
migrate:
	cd api && bunx wrangler d1 migrations apply DB --remote --env production

# Publishes the commit you are on. Push it first, because GitHub builds the files (the "files" job).
deploy: test
	test -z "$$(git status --porcelain)" || { echo "Commit your changes first."; exit 1; }
	test -d web/releases/$(COMMIT) || gh run download --name dist-$(COMMIT) --dir web/releases/$(COMMIT)
	cd web && DIST=releases/$(COMMIT) bun scripts/release.ts sign
	cd api && bunx wrangler deploy --env production
	cd web && bunx wrangler deploy --env production --assets releases/$(COMMIT)
	cd web && bun scripts/release.ts watch
	@echo "Now commit and push release/latest.json."

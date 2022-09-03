.PHONY: install build test typecheck seed start web

install:
	npm install --no-package-lock

typecheck:
	npm run typecheck

test:
	npm test

build:
	npm run build

seed:
	npx tsc -p tsconfig.server.json && node dist/scripts/seed.js

start:
	npm run build:server && node dist/src/server/index.js

web:
	npm run dev:web

# Contributing

## Workflow

1. Create a feature branch from `main`.
2. Make one logical change per commit, Conventional Commits messages
   (`feat:`, `fix:`, `refactor:`, `test:`, `chore:`, `docs:`).
3. Before opening a PR run: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
4. Refactor work follows approval gates: audit -> plan -> owner approval -> implementation steps.
5. Preserve public API routes, response shape `{success, data|error}`, permission keys,
   DB schema, and Arabic RTL UI strings unless a change is a justified bug fix explained in the PR.
6. Money is always integer minor units (see docs/adr/0002). Never hard-delete financial records.

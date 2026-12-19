# ADR 0001: Modular monolith module layout

## Context

Multi-branch POS with sales, inventory, purchasing, accounting and analytics in one deployable.

## Decision

npm workspaces monorepo: apps/api (Express modules by domain), apps/web (React features),
packages/shared (permissions, money, barcode). Target per-module layout:
routes/controller/service/model/schemas/index, adopted incrementally.

## Consequences

Single deploy, shared types; large route files are being split step by step without API changes.

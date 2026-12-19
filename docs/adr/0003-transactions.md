# ADR 0003: Transactions for financial operations

## Context

Sale/return/purchase must move stock, money and journals atomically.

## Decision

MongoDB replica set required; each financial operation runs in one transaction with
atomic conditional stock updates, idempotency keys and audit logs. Exchange is currently a
linked return + sale (not one transaction) and is documented as such.

## Consequences

No partial sales; Atlas/local replica set needed; exchange atomicity is a known follow-up.

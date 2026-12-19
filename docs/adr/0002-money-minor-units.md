# ADR 0002: Money as integer minor units

## Context

Float rounding corrupts invoices, journals and balances.

## Decision

All money stored/calculated as integer minor units (agorot); conversion only at display/input
edges via @pos/shared money helpers. Server computes prices, discounts and promotions.

## Consequences

Exact arithmetic; every amount field must be validated as integer.

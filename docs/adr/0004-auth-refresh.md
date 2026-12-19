# ADR 0004: Auth and refresh-token design

## Context

Cookie-based auth for a same-origin web app with role/branch scoping.

## Decision

Short-lived JWT access cookie (httpOnly, secure in production, sameSite=lax) plus rotating
refresh token stored SHA-256 hashed with family id; reuse of a rotated token revokes the
family; rotation claims the token atomically. RBAC + branch scope enforced in backend per request.

## Consequences

Stolen refresh reuse is detected; CSRF relies on sameSite + same-origin (explicit Origin check planned).

# 01 — Vision & Goals

## Problem

We run many internal services. Today every service solves authentication on its own: its own login page, its own user table or its own AD wiring, and its own permission checks. The consequences:

- Users must remember many logins and sign in to each service separately.
- Joiners/movers/leavers must be provisioned/deprovisioned service by service; deprovisioning is late or forgotten.
- There is no single place to answer "who can do what, where?" and no single switch to turn off a user everywhere.
- Every new service reimplements the same auth plumbing before it can ship a feature.

Most of our users live in Windows Active Directory, but not all: contractors and partners need accounts that do not belong to the domain. Both kinds must reach all services with one login.

## Vision

A **central, self-hosted Identity Provider (IdP)** — owned by us, built on our NestJS template — that gives every service a "Login with SSO" experience identical in shape to "Login with Google":

1. A user opens any registered service, is redirected to the IdP's single login page, and signs in **once** with either their **domain (AD) credentials** or a **local account**.
2. The user gets silent SSO into every other service from then on.
3. **Authorization is also central**: each service declares the actions it exposes (`service.controller.action`); IdP admins grant those claims to users; the IdP packs the user's claims into per-service JWT access tokens; services enforce locally.
4. Admins can **track logged-in users** and **revoke** any of them at any time — killing their refresh tokens and notifying services within seconds.

## Why build custom instead of AD FS / Keycloak

- We want full control of the login UX, branding and custom flows now, and expect **many custom additions later** (custom consent screens, workflow-driven access grants, domain-specific policies).
- The claims-broker design (services publish their action catalog; authorization is granted centrally at service/controller/action granularity) is ours and does not exist in off-the-shelf products in this shape.
- We still avoid hand-rolling the OIDC protocol: the certified `oidc-provider` library is the protocol core, and our code is the customization around it. AD remains the identity source for domain users, so we inherit its account lockout policy rather than replacing it.

## In scope

- OIDC Authorization Code + PKCE flows; per-service access tokens (JWT) with claims.
- Login page backed by two identity sources: **AD (LDAP bind)** and **local users** (admin-created).
- Canonical user model unifying both sources into one `sub`.
- Claims catalog fed by services over a message broker; admin UI for claim grants at three levels.
- Refresh token rotation with reuse detection; session registry; admin revocation; back-channel logout.

## Out of scope (for the first release)

- Self-service signup / invite links / email verification for local users (admin-created only at first; the model keeps room for it).
- MFA (design leaves an `amr`-based extension point).
- Kerberos/SPNEGO desktop SSO (natural later addition on the AD source; see [03](./03-identity-sources.md)).
- Social logins (the identity-source abstraction allows adding them later without redesign).

## Success criteria

1. A domain user logs in **once** and accesses all registered services without typing credentials again.
2. A local (non-AD) user created by an admin has the same SSO experience as a domain user.
3. An admin grants `inventory` (service level) to a user and the user can use every action of the inventory service; grants of `inventory.products` cover its actions; a grant of the exact action covers only that action.
4. Admin revokes a user's session; within seconds the user is blocked in services and their next refresh fails.
5. Adding a new service = registering an OIDC client + decorating its routes with `@RequireClaim()` + configuring the broker connection. No bespoke auth code.

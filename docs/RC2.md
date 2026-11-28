<!--
SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
SPDX-License-Identifier: Apache-2.0
-->

# RC2 — Unified Employee Service Portal

Status: local pre-release candidate; not released, not production-certified, and not endorsed by upstream.
Scope: ESM only. Platform and Procurement remain independent and frozen. RC1 remains the fallback.

## Baselines and behavior

- ESM base: `e1d602566d3e1847e2dce88eec3cc4f68498317f` (RC1). RC2 changes are in the reviewed checkout, not in the RC1 tag.
- Platform checkout: `89f17a75df50cd84f7ede9cb095130bcfadc8516`; frozen runtime: `f401b6e79930a1386e71e92a91ae6a909cfa1e59`.
- Procurement RC1: `70ec5a6a12da119d198378c22ceee769f5c93506`; its CLI and stack are separate.
- `/` is the shared home, `/requests` is the unified personal view, `/it` and `/hr` are service dashboards. Existing personal, queue, detail, edit and audit URLs remain available according to permissions.
- One BFF/Keycloak session; only services discovered for the caller are offered. A failed module is reported separately. On session expiry, previous route data is removed.
- Record writes remain authorized by the Platform; the UI also checks the specific operation scope, canonical ownership, workflow editability and allowed actions. Staff cannot process their own records where `notByCreator` applies.
- IT and HR records are not pooled into a new store. Procurement runs against a separate instance of the same frozen runtime; this is not evidence of simultaneous deployment on one instance.

## Local startup

Windows 11 + Git Bash + Docker Desktop was used for verification. Use Node >=22.12, Git, Bash, OpenSSL, curl and Docker Compose >=2.24.4. Allow at least 20 GB free before a cold build; stop below 10 GB. A cold build on a different machine and Linux/macOS have not been verified.
Use the actual reviewed RC2 source checkout (currently unpublished), not a clone of the old RC1 tag. In a separate Platform checkout, verify the exact Platform SHA above. Do not change existing RC1 checkouts, realm, volumes, ports or browser profile.

In a fresh Git Bash shell at the RC2 ESM root, with the three ports free:

```bash
export PLATFORM_DIR=/path/to/isolated/opentrix-v1-candidate
test "$(git -C "$PLATFORM_DIR" rev-parse HEAD)" = 89f17a75df50cd84f7ede9cb095130bcfadc8516 || exit 1
export ESM_STACK_PROJECT=opentrix-esm-rc2
export ESM_PLATFORM_HTTPS_PORT=19844 ESM_KEYCLOAK_PORT=19880 ESM_PORT=19874
. deploy/settings.sh
deploy/platform-stack.sh up
deploy/provision-keycloak.sh
docker cp "$ESM_STACK_PROJECT-ingress-1:/data/caddy/pki/authorities/local/root.crt" "$ESM_LOCAL_DIR/caddy-root.crt"
(cd bff && npm ci && npm run build) && (cd web && npm ci && npm run build)
deploy/run-bff-local.sh
```

Open `http://localhost:19874` in a separate browser profile. Do not reuse the RC1 browser cookies. The three RC2 fixtures are provisioned only under the exact project name `opentrix-esm-rc2`; the nine existing RC1 mappings are unchanged.

| Username | Roles | Local password variable |
| --- | --- | --- |
| `esm-portal-employee` | IT requester + HR employee | `ESM_PASSWORD_PORTAL_EMPLOYEE` |
| `esm-rc2-agent-requester` | IT requester + agent; HR employee | `ESM_PASSWORD_RC2_AGENT_REQUESTER` |
| `esm-rc2-no-access` | No ESM roles | `ESM_PASSWORD_RC2_NO_ACCESS` |
| `esm-dual` | IT requester; HR employee + manager | `ESM_PASSWORD_DUAL` |
| `esm-manager` | HR manager | `ESM_PASSWORD_MANAGER` |

Passwords are generated locally in `.local/opentrix-esm-rc2/esm.env`; never publish that file, `platform.env`, auth storage states, or tokens. See [development guide](DEVELOPMENT.md) for other RC1 fixture names.

### Existing Windows stack / recovery

If the same isolated RC2 containers already exist, start PostgreSQL, wait until healthy, start Keycloak, wait until healthy, then start backend and ingress. Use only the `opentrix-esm-rc2-` container names, verify project labels first, and do not recreate Keycloak (its subject IDs must stay stable). A successful unauthenticated HTTPS API probe returns 401; the BFF root should return 200. Do not disable TLS verification.
On this machine the local launcher uses the ports above and a static directory outside `.local`; it is ignored by Git. To reproduce the BFF launch without that machine-specific script, use the same exports above and the following in Git Bash after a successful build, if Express fails to serve a checkout under `.local`:

```bash
export ESM_STATIC_DIR="$(cygpath -am "$LOCALAPPDATA/OpenTrix/rc2-static")"
mkdir -p "$ESM_STATIC_DIR"
cp -R web/dist/. "$ESM_STATIC_DIR/"
deploy/run-bff-local.sh
```

The CA path is set by `deploy/env.sh`. Use a separate directory for RC2 and copy the latest build after every rebuild. The exact existing local launcher was successfully restarted during AI-operated verification; the portable variant above has not been tested on a second machine.
If the Docker default address pools are exhausted, do not prune networks or delete volumes. The verified RC2 stack used a local Compose override specifying `networks.default.ipam.config[0].subnet: 10.250.63.0/24`. This is an example only; inspect all existing subnets and host/VPN routes first. For a new project whose initial `up` failed solely on subnet allocation, retain its generated env and apply a reviewed non-overlapping override as the final `-f` argument to the same Compose invocation in `deploy/platform-stack.sh`. Do not recreate existing stacks or reuse an occupied subnet. This fallback is host-specific and not a clean-machine reproduction guarantee.

## Authorization and accepted limitations

- `own`: unified view loads at most 20 per source and merges the latest 20; only metadata is rendered. It checks each record's owner and revalidates metadata.
- Known `all`: no list request in the unified view. It offers a personal list link for permitted users. Service-specific personal lists may scan at most 500 authorized candidates, filter ownership before counting/paging and disclose truncated results.
- Accepted option A: token refresh may widen read scope between discovery and list requests. A broader payload can reach the browser; foreign-owner or unverified results are withheld from the view. This is not a server-side data-minimization guarantee. The race test simulates stale metadata with a live broader Core response; a real mid-request Keycloak role change was not tested.
- HR manager/auditor read tenant-wide (including drafts) per RC1 manifest; no direct-report/department scope. Audit redaction is not record-field redaction.
- A 404 can mean missing or hidden. It is not proof a write failed. Explicit create retry uses the same UUID and payload; Core remains authoritative. If reconciliation receives 403/404 after an unknown write and access is lost, a session-local generic warning survives route removal, with no retained record data. It does not survive a full reload/sign-out; do not create a replacement until the original is checked.
- See existing [README](../README.md#limitations) for demo-mode limitations.

## Verification provenance

RC2.3: Codex reported 83 Web and 25 BFF tests; the pre-release review independently reran both. The original Playwright JSON recorded 126 expected, 2 legitimate desktop skips, zero unexpected/flaky.
RC2.4: AI-operated browser/API checks on the isolated ESM stack and CLI checks on Procurement's existing independent smoke stack. All 9 business groups passed (21 Procurement assertions); the first aggregate check stopped on an ambiguous test selector and passed on a corrected recheck without creating duplicate requests. The owner approved acceptance based on this evidence, not a claim that all tests were personally operated by the owner.
Local evidence (ignored, do not publish raw auth files): ESM `.local/opentrix-esm-rc2/ai-uat-20261129-001521/` contains JSON reports and 12 screenshots; Procurement `.local/opentrix-procurement-m63-smoke/ai-uat-20261129-001852.json`. These are pre-final-fix results.

RC2.5b: final Web typecheck and build passed, Web tests 87/87, BFF tests 25/25 and build passed, E2E typecheck passed. Playwright on the isolated RC2 stack (including outage recovery) recorded 126 passed, 2 desktop-only skips for mobile cases, 0 unexpected and 0 flaky; exit 0. Evidence: `.local/opentrix-esm-rc2/final-regression-20261129-002710/playwright-final.json`, SHA-256 `98e04bdb107390479da8771e67a400aedc81958c27034f47670c070f4f656c25`. The BFF returned HTTP 200 afterward. Project-specific secret scanning covered 24 local secret values with no matches in scanned source/build files. No upstream approval or public release is implied.

Run regression in the reviewed checkout only, with the same project/port environment:

```bash
(cd web && npm run typecheck && npm test && npm run build)
(cd bff && npm test && npm run build)
export NODE_EXTRA_CA_CERTS="$ESM_LOCAL_DIR/caddy-root.crt"
(cd e2e && npm ci && npx playwright install chromium && npx playwright test portal.spec.ts ticket-flow.spec.ts hr-flow.spec.ts security.spec.ts hr-security.spec.ts layout.spec.ts session.spec.ts categories.spec.ts search-pagination.spec.ts ui-polish.spec.ts outage.spec.ts)
node scripts/scan-secrets.mjs
git diff --check
```

For an intentional outage scenario, export `ESM_E2E_OUTAGE=1` before the command above, only against isolated RC2; never run it against RC1. The existing generic secret scanner does not read project-specific env files; separately check local RC2 secret values without printing them. Do not claim final release or upstream approval from local verification alone.

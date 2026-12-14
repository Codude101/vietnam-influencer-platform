# Vietnam Sports Nutrition Micro-Influencer Commerce & Incentive Platform

Implementation of **`Vietnam_Influencer_Platform_SRS_v1.docx` (v1.0)** — a mobile-first, bilingual (`Tiếng Việt` / `English`), fail-closed retail-sales affiliate and incentive platform built for Vietnam sports nutrition (`HYDRA 0`, `ENERGY 40`, `ENDURA 80`, `SALT+`).

## Quick Start (Zero-Setup Local Mode)

```bash
npm install
npm run db:setup   # Pushes Prisma schema & seeds 4 SKUs, 8 RBAC roles, sample orders & payouts
npm run dev        # Starts app on http://localhost:3000
```

Run the full **15-gate automated acceptance suite (`AT-01` through `AT-15`)**:

```bash
npm test
```

## Production / UAT PostgreSQL Mode

1. Start PostgreSQL 16 via Docker Compose:
   ```bash
   docker compose up -d
   ```
2. Set `DATABASE_URL` in `.env` to point at your local PostgreSQL 16 instance (`localhost:5432/vn_influencer_platform`).
3. Deploy schema with `npx prisma db push --schema=prisma/schema.postgres.prisma` and seed via `npm run db:seed`.

## Architecture & Regulatory Guarantees

- **Fail-Closed Statutory Gating (`src/lib/engine/regulatory-gate.ts`)**:
  - Three operating modes: `DIRECT_AFFILIATE`, `CROSS_REFERRAL` (single-pool split <= 100%), and `REGULATED_MLM` (**strictly OFF** until Vietnam Decree 137/2026/ND-CP authorization and a Legal-approved MLM plan are active).
  - Separate gates for **Product SKU safety declaration** (Decree 15/2018/ND-CP) and **Advertising Claims** (`FR-005`, `AT-07`).
  - **Physician & Healthcare Restriction**: Physician patient-referral incentives are prohibited by default (Law 15/2023/QH15, `FR-002`, `AT-06`).
  - **Emergency Runtime Kill-Switches**: Instant no-deploy disable switches across `FEATURE`, `OPERATING_MODE`, `SKU`, `CATEGORY`, and `GEOGRAPHY`.
- **10-Step Exact Decimal Commission & Ledger Engine (`src/lib/engine/commission-engine.ts`)**:
  - Uses `decimal.js` (`ROUND_HALF_UP`, zero floating-point arithmetic) in `VND`.
  - Evaluates `authenticate -> verify order -> product/claim gate -> influencer/self-purchase gate -> professional restriction -> plan/regulatory gate -> attribution -> base commission -> campaign precedence/stacking -> caps/atomic budget -> immutable double-entry journal`.
  - Refunds append compensating `DEBIT` (`REFUND_REVERSAL`) entries without mutating historical earned rows (`AT-04`).
  - Payout batches calculate Vietnam PIT withholding, prevent negative payouts (`FR-014`), and verify `Net Journal == Settled Gross Payouts + Net Wallet Liabilities` (`AT-13`).
- **RBAC, Segregation of Duties & Tamper-Evident Audit (`src/lib/auth.ts`, `src/lib/audit.ts`)**:
  - 8 roles (`INFLUENCER`, `REGIONAL_MANAGER`, `COMMERCIAL_ADMIN`, `FINANCE_APPROVER`, `LEGAL_APPROVER`, `SUPPORT`, `SYSTEM_ADMIN`, `AUDITOR`), resource-scoped endpoints (`AT-11`), PII masking for Support/Regional/Auditor, multi-stage campaign approval (`Commercial Draft -> Finance -> Legal`, `AT-14`), and SHA-256 hash-chained audit logs (`NFR-08`).

## Deliverables Included

- `prisma/schema.prisma` & `prisma/schema.postgres.prisma` — Complete Section 6 data model & indexes
- `openapi.yaml` & `GET /v1/openapi` — OpenAPI 3.1 contract
- `docker-compose.yml` — PostgreSQL 16 infrastructure configuration
- `prisma/seed.ts` — Seeded non-production data across all 4 SKUs and 8 roles
- `tests/acceptance-gates.test.ts` — Automated UAT verification (`AT-01`..`AT-15`, including 1,000-user onboarding & 300-concurrent-user load test)

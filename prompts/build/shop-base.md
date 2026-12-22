Build the base of `corner-shop`, a small but realistic online-shop HTTP API, in this empty folder. Follow the house rules attached.

It is the target that an automated auditor will test over HTTP only, so the HTTP contract must be exact, deterministic and fully documented in API.md.

Stack: Hono (with @hono/node-server for `npm start`), Vitest, TypeScript. No other runtime dependencies. In-memory storage only.

Entry point: `src/app.ts` exports `createApp(options?: { now?: () => Date })`, returning a Hono app with its own fresh, freshly seeded state on every call. Tests use `const app = createApp(); await app.request('/path', {...})`.

Money is always integer paise in fields ending `Paise`. Errors are always `{ "error": { "code": "snake_case", "message": "..." } }` with the right status; unexpected errors give 500 `internal_error` with no details. Malformed JSON gives 400 `bad_json`. Invalid fields give 422 `invalid_input`. Unknown fields are ignored.

Auth: `Authorization: Bearer <token>`. Seeded: `token-alice` (customer alice), `token-bob` (customer bob), `token-admin` (admin). Missing or unknown token gives 401 `unauthenticated`; wrong role gives 403 `forbidden`. Another customer's resource gives 404 `not_found`, so existence never leaks.

Seeded products (id, name, category, pricePaise, stock): p-tea Assam Tea grocery 25000 40; p-rice Basmati Rice grocery 18000 25; p-soap Neem Soap home 4500 100; p-lamp Desk Lamp home 129900 5; p-book Notebook stationery 9900 60; p-pen Gel Pen stationery 2000 200.

Modules under src/, one folder each with routes separate from logic: products, cart, pricing, coupons, stock, orders, refunds, accounts, reports. Base behaviour only:
- GET /products, GET /products/:id (public)
- GET /cart; POST /cart/items {productId, quantity} (integer 1..50, adds to an existing line, 409 `out_of_stock` when the line would exceed stock); DELETE /cart/items/:productId
- POST /orders creates an order from the cart, reduces stock, empties the cart, 201; empty cart gives 409 `empty_cart`. Order: id (`o-1`, `o-2`, ...), customer, status `placed`, lines [{productId, name, quantity, unitPaise, linePaise}], subtotalPaise, discountPaise, totalPaise, createdAt ISO
- GET /orders (own only, oldest first), GET /orders/:id (own, or admin)
- Coupons: seeded `WELCOME10` = 10% off the subtotal, rounded down to a whole paise. POST /cart/coupon {code}; unknown gives 404 `coupon_not_found`. GET /cart returns lines, subtotalPaise, discountPaise, totalPaise, coupon (or null)
- POST /orders/:id/refund (own, or admin): full refund of a `placed` order, restores stock, status `refunded`; a second refund gives 409 `already_refunded`
- GET /account returns {id, role, name, email}
- GET /admin/reports/sales (admin): {orders, revenuePaise} counting non-refunded orders

Also write:
- API.md: every route, auth, seeded data, field rules, status codes and error codes, precise enough to write tests from without seeing code.
- SECURITY.md: these standing promises, each with one line of explanation. S1 a customer can read or change only their own orders, cart and account. S2 prices, totals and discounts are never taken from the client. S3 user text is never run as a query, path or code. S4 admin routes refuse non-admins. S5 errors never reveal secrets, tokens or stack traces. S6 bad or huge input gets a 4xx, never a crash or 5xx.
- tests/ with one file per module, plus tests/support.ts holding a small typed request helper.
- package.json (name corner-shop, private, scripts start, typecheck, test, coverage), tsconfig.json, vitest.config.ts (coverage for src/**, reporters text and lcov; include tests/**/*.test.ts), .gitignore, sonar-project.properties (organization `sai03skar`, projectKey `Sai03SkAr_corner-shop`, sources src, tests tests, lcov path).
- .github/workflows/ci.yml: on push to main and pull_request to main; checkout with fetch-depth 0; Node 22; npm ci; typecheck; coverage; then SonarSource/sonarqube-scan-action pinned to v9.0.0 with SONAR_TOKEN from secrets. `permissions: contents: read`.
- README.md: what it is, how to run it, and a clear note that this is a demo target for Alibi (github.com/Sai03SkAr/Night-Shift) and that some of its pull requests contain deliberately planted bugs, declared here and revealed after the audit.

LICENSE already exists; leave it alone. Install dependencies, then run typecheck and coverage.

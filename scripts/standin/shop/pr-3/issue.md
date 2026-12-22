# Limit one cart line to 10 units

A cart line holds at most 10 units of one product. Asking for more is refused.

- `POST /cart/items` with `{ "productId": <string>, "quantity": <integer> }` needs a token (`Authorization: Bearer <token>`). Without a valid token it answers `401` and `{ "error": { "code": "unauthenticated" } }`, whatever the quantity.
- `quantity` is a number of units. A quantity from 1 to 10 is accepted as before: it answers `200` and `{ "lines": [...] }`, and the new line is in the cart.
- A quantity above 10 answers `400` and `{ "error": { "code": "too_many" } }`, and the cart is left unchanged. The boundary is exact: 10 is accepted and 11 is refused.
- Each request adds its own line, so two requests of 10 units of the same product give two lines of 10.
- `GET /cart` is unchanged.

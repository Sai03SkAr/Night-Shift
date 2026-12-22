# Free shipping over 500 rupees

Customers pay a flat shipping fee on small orders, and shipping is free on larger ones. This adds a route that tells the shopper the shipping fee for an order total.

- `GET /shipping?totalPaise=<n>` answers `200` and `{ "shippingPaise": <fee> }`. No token is needed.
- `totalPaise` is the order total in paise, an integer (500 rupees is 50000 paise). `shippingPaise` is the fee in paise.
- A total over 50000 paise ships free: `shippingPaise` is `0`.
- A total of 50000 paise or less pays the flat fee of 4000 paise (40 rupees). The boundary is exclusive: a total of exactly 50000 paise still pays 4000, and 50001 pays 0.
- Nothing else changes: the cart routes and their tokens work as before.

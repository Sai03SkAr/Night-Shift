# Shop API

- `GET /cart` returns the signed-in customer's cart as `{ "lines": [...] }`. Without a token it answers 401.
- `POST /cart/items` with `{ "productId", "quantity" }` adds a line to the cart and answers 200.

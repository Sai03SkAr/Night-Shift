# Shop API

Money is always an integer number of paise (100 paise = 1 rupee). Every body and response is JSON.

## Tokens

A request sends its token as `Authorization: Bearer <token>`. The cart routes below need a valid token. A missing or unknown token is refused with `401` and `{ "error": { "code": "unauthenticated" } }`, whatever the route does with the body. Any other path or method answers `404` and `{ "error": { "code": "not_found" } }`.

## The cart line

A cart line is exactly `{ "productId": string, "quantity": integer }`. `quantity` is a number of units. Each customer has their own cart, and a new cart is empty.

## Routes

- `GET /cart` (token needed) answers `200` and `{ "lines": [<cart line>, ...] }`, the signed-in customer's lines in the order they were added. An empty cart gives `{ "lines": [] }`.
- `POST /cart/items` (token needed) with a cart line as its body, for example `{ "productId": "p-pen", "quantity": 25 }`, appends that line to the signed-in customer's cart and answers `200` and `{ "lines": [...] }`, the whole cart after the change.

## What the code does today

- The body of `POST /cart/items` is not checked: any `quantity` is accepted, including 0, negative and very large numbers.
- Every `POST /cart/items` appends a new line. Adding the same product twice gives two lines, not one line with the quantities added up.

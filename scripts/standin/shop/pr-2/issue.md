# Coupons take ten percent off

Marketing wants a coupon that takes ten percent off. This adds a route that applies it to a total.

- `POST /coupon` with the body `{ "totalPaise": <n> }` answers `200` and `{ "totalPaise": <new total> }`. No token is needed.
- `totalPaise` in the body is the cart total in paise, an integer. The new total is in paise too.
- The discount is 10 percent of the total, rounded to the nearest whole paise (a half rounds up). The new total is the old total minus the discount. So 20000 becomes 18000, and 15 becomes 13.
- A total of 0 stays 0.
- Nothing else changes: the cart routes and their tokens work as before.

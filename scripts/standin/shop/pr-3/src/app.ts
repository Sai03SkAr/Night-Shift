interface Init { method?: string; headers?: Record<string, string>; body?: string }
interface Line { productId: string; quantity: number }

const FREE_ABOVE_PAISE = 50000;
const FLAT_PAISE = 4000;
const COUPON_PERCENT = 1;
const MAX_QUANTITY = 10;
const TOKENS: Record<string, string> = { "token-alice": "alice", "token-bob": "bob" };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function createApp() {
  const carts = new Map<string, Line[]>();
  return {
    async request(path: string, init: Init = {}): Promise<Response> {
      const url = new URL(path, "http://shop.test");
      const method = init.method ?? "GET";
      const customer = TOKENS[(init.headers?.["Authorization"] ?? "").replace("Bearer ", "")];
      if (url.pathname === "/shipping" && method === "GET") {
        const total = Number(url.searchParams.get("totalPaise"));
        return json(200, { shippingPaise: total > FREE_ABOVE_PAISE ? 0 : FLAT_PAISE });
      }
      if (url.pathname === "/coupon" && method === "POST") {
        const { totalPaise } = JSON.parse(init.body ?? "{}") as { totalPaise: number };
        return json(200, { totalPaise: totalPaise - Math.round((totalPaise * COUPON_PERCENT) / 100) });
      }
      if (url.pathname === "/cart" || url.pathname === "/cart/items") {
        if (customer === undefined) return json(401, { error: { code: "unauthenticated" } });
        const lines = carts.get(customer) ?? [];
        if (url.pathname === "/cart" && method === "GET") return json(200, { lines });
        if (url.pathname === "/cart/items" && method === "POST") {
          const line = JSON.parse(init.body ?? "{}") as Line;
          if (line.quantity > MAX_QUANTITY) return json(400, { error: { code: "too_many" } });
          carts.set(customer, [...lines, line]);
          return json(200, { lines: carts.get(customer) });
        }
      }
      return json(404, { error: { code: "not_found" } });
    },
  };
}

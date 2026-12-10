const ordersPath = "/api/v1/orders/me";
const sellerOrigin = "https://www.eldorado.gg";
const states = new Set(["Paid", "Disputed", "Delivered", "Received", "Completed", "Canceled", "PendingReview"]);
const orderIdPattern = /^\/orders\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
const encoder = new TextEncoder();
let session;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function authorized(header, secret) {
  if (!header?.startsWith("Bearer ") || header.length > 4096) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), {name:"HMAC", hash:"SHA-256"}, false, ["sign", "verify"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(secret));
  return crypto.subtle.verify("HMAC", key, signature, encoder.encode(header.slice(7)));
}

async function sellerRequest(path, options) {
  const response = await fetch(sellerOrigin + path, {
    ...options, redirect:"error", signal:AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const label = path.includes("/authentication/") ? "lấy token" : "đọc đơn";
    const status = [400, 401, 403, 404, 429].includes(response.status) ? response.status : 502;
    throw new RequestError(status, `Eldorado từ chối ${label} (HTTP ${response.status}).`);
  }
  return response.json();
}

async function token(env) {
  if (!session || session.expires <= Date.now()) {
    const pending = {expires:Infinity};
    pending.value = sellerRequest("/api/authentication/seller/token", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({clientId:env.ELDORADO_CLIENT_ID, clientSecret:env.ELDORADO_CLIENT_SECRET}),
    }).then(({accessToken, expiresIn}) => {
      if (!accessToken) throw new RequestError(502, "Eldorado chưa trả token Seller API.");
      pending.expires = Date.now() + Math.max(0, (Number(expiresIn) || 900) - 30) * 1000;
      return accessToken;
    }).catch((error) => {
      if (session === pending) session = undefined;
      throw error;
    });
    session = pending;
  }
  return session.value;
}

async function readOrders(path, env) {
  const access = await token(env);
  const credentials = session;
  const get = (value) => sellerRequest(path, {
    headers:{Authorization:`Bearer ${value}`, swagger:"Swager request"},
  });
  try {
    return await get(access);
  } catch (error) {
    if (error.status !== 401) throw error;
    if (session === credentials) session = undefined;
    return get(await token(env));
  }
}

function salesQuery(input) {
  const group = input.get("group") || "Regular";
  const state = input.get("state");
  if (!["Regular", "Historical"].includes(group) || (state && !states.has(state))) {
    throw new RequestError(400, "Bộ lọc đơn hàng không hợp lệ.");
  }
  const params = new URLSearchParams({
    displayFilter:"DisplaySellingOrders", orderGroup:group, pageSize:"50",
    isAscendingDateOrder:String(input.get("ascending") === "1"),
  });
  if (state) params.set("orderState", state);
  if (input.get("query")) params.set("query", input.get("query").slice(0, 250));
  if (input.get("cursor")) {
    params.set("cursorValue", input.get("cursor"));
    params.set("pageDirection", "Next");
  }
  return params;
}

function money(value) {
  if (!/^[A-Z]{3}$/.test(value?.currency) || value.amount == null || !Number.isFinite(Number(value.amount))) return null;
  return {currency:value.currency, amount:value.amount};
}

function orderView(raw, detail = false) {
  const offer = raw.orderOfferDetails || {};
  if (typeof raw.id !== "string" || !orderIdPattern.test("/orders/" + raw.id)) {
    throw new RequestError(502, "Mã đơn do Eldorado trả về không hợp lệ.");
  }
  const view = {
    id:raw.id, title:offer.offerTitle || "Đơn hàng", categoryTitle:offer.gameCategoryTitle,
    buyer:raw.buyerUsername || raw.buyerInfo?.user?.username, created:raw.createdDate,
    state:raw.state?.state, quantity:raw.purchaseQuantity, total:money(raw.totalPrice),
  };
  if (detail) Object.assign(view, {
    description:offer.description, fee:money(raw.sellerPayments?.sellerFees),
    deliveryDue:raw.guaranteedDeliveryDate,
    timeline:(raw.stateLogs || []).map((entry) => ({state:entry.state, date:entry.createdDate})),
  });
  return view;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const headers = {"Cache-Control":"no-store", "Vary":"Origin"};
    if (origin !== env.DASHBOARD_ORIGIN) return new Response(null, {status:403, headers});
    headers["Access-Control-Allow-Origin"] = origin;
    if (request.method === "OPTIONS") return new Response(null, {status:204, headers:{
      ...headers, "Access-Control-Allow-Methods":"GET", "Access-Control-Allow-Headers":"Authorization",
    }});
    const json = (data, status = 200) => Response.json(data, {status, headers});
    if (request.method !== "GET") return json({error:"Worker chỉ hỗ trợ đọc đơn hàng."}, 405);
    try {
      if (!env.DASHBOARD_ACCESS_KEY || !env.ELDORADO_CLIENT_ID || !env.ELDORADO_CLIENT_SECRET) {
        throw new RequestError(503, "Worker chưa được cấu hình đầy đủ.");
      }
      if (!await authorized(request.headers.get("Authorization"), env.DASHBOARD_ACCESS_KEY)) {
        throw new RequestError(401, "Mã truy cập Worker không đúng.");
      }
      const url = new URL(request.url);
      if (url.pathname === "/connection") {
        await readOrders(ordersPath + "/seller/orders?displayFilter=DisplaySellingOrders&orderGroup=Regular&pageSize=1", env);
        return json({connected:true});
      }
      if (url.pathname === "/orders") {
        const payload = await readOrders(`${ordersPath}/seller/orders?${salesQuery(url.searchParams)}`, env);
        if (!Array.isArray(payload.results)) throw new RequestError(502, "Eldorado trả danh sách đơn không hợp lệ.");
        return json({orders:payload.results.map((row) => orderView(row)), next:payload.nextPageCursor ?? null});
      }
      const match = orderIdPattern.exec(url.pathname);
      if (!match) throw new RequestError(404, "Không tìm thấy đường dẫn.");
      const payload = await readOrders(`${ordersPath}/${match[1]}`, env);
      return json({order:orderView(payload, true)});
    } catch (error) {
      if (error instanceof RequestError) return json({error:error.message}, error.status);
      return json({error:"Không đọc được phản hồi từ Eldorado. Hãy thử lại."}, 502);
    }
  },
};

"use strict";

const stateLabels = {
  Paid:"Chờ giao", Delivered:"Đã giao", Received:"Đã nhận", Completed:"Hoàn tất",
  Canceled:"Đã hủy", Disputed:"Tranh chấp", DeliveredDisputed:"Tranh chấp",
  PendingReview:"Chờ đánh giá", Initialized:"Đang tạo",
};
const currentDate = new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Ho_Chi_Minh", dateStyle:"short"});
const localDate = new Intl.DateTimeFormat("vi-VN", {timeZone:"Asia/Ho_Chi_Minh", dateStyle:"short", timeStyle:"short"});
const justDay = new Intl.DateTimeFormat("vi-VN", {timeZone:"Asia/Ho_Chi_Minh", day:"numeric", month:"numeric"});
const moneyUsd = (amount) => ({amount,currency:"USD"});
const demoOrders = [
  {id:"MAU-013", title:"Dragon Cannelloni · Rainbow", categoryTitle:"Items", buyer:"Khách mẫu A", quantity:1, total:moneyUsd(34.66), fee:moneyUsd(5.20), state:"Paid", age:1},
  {id:"MAU-012", title:"Kraken · 200 M/s", categoryTitle:"Items", buyer:"Khách mẫu B", quantity:2, total:moneyUsd(93.28), fee:moneyUsd(13.99), state:"Completed", age:4},
  {id:"MAU-011", title:"Garama and Madundung · Rainbow", categoryTitle:"Items", buyer:"Khách mẫu C", quantity:1, total:moneyUsd(6.67), fee:moneyUsd(1), state:"Completed", age:10},
  {id:"MAU-010", title:"Cerberus · Gold", categoryTitle:"Items", buyer:"Khách mẫu D", quantity:1, total:moneyUsd(5.32), state:"Canceled", age:14},
  {id:"MAU-004", title:"Hydra Dragon Cannelloni", categoryTitle:"Items", buyer:"Khách mẫu E", quantity:3, total:moneyUsd(42), fee:moneyUsd(6.30), state:"Completed", age:100, historical:true},
].map((order) => ({...order, created:new Date(Date.now()-order.age*86400000).toISOString()}));

let salesRows = [];
let salesNext = "";
let loadedFilter = "";
let salesVersion = 0;
let orderVersion = 0;
let overviewVersion = 0;
let viewedOrder;
let ordersConnection;

async function requestHostedOrders(connection, path, params) {
  const url = new URL(path, connection.origin);
  if (params) url.search = params.toString();
  let response;
  try {
    response = await fetch(url, {
      headers: {Authorization: `Bearer ${connection.key}`},
      cache: "no-store", credentials: "omit", redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error("Không liên hệ được Worker. Kiểm tra địa chỉ và trạng thái triển khai.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || `Worker trả về phản hồi không hợp lệ (HTTP ${response.status}).`);
  return data;
}

function formatMoney(value) {
  return value?.currency && value.amount != null ?
    new Intl.NumberFormat("vi-VN", {style:"currency", currency:value.currency}).format(value.amount) : "—";
}

function formatOrderDate(value) {
  return value && Number.isFinite(Date.parse(value)) ? localDate.format(new Date(value)) : "—";
}

function statusPill(state) {
  const member = document.createElement("span");
  member.className = "pill";
  if (state === "Completed") member.classList.add("active");
  if (state === "Paid") member.classList.add("paused");
  if (["Canceled", "Disputed", "DeliveredDisputed"].includes(state)) member.classList.add("closed");
  member.textContent = stateLabels[state] ?? state ?? "—";
  return member;
}

function renderSales() {
  const table = $("#sales-rows");
  table.replaceChildren();
  for (const order of salesRows) {
    const row = table.insertRow();
    const item = cell(row, order.title);
    if (order.categoryTitle) {
      const category = document.createElement("small");
      category.textContent = order.categoryTitle;
      item.append(category);
    }
    cell(row, order.buyer || "—");
    cell(row, formatOrderDate(order.created));
    cell(row, "").append(statusPill(order.state));
    cell(row, order.quantity ?? "—");
    cell(row, formatMoney(order.total));
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Xem đơn";
    open.setAttribute("aria-label", `Xem đơn ${order.title}`);
    open.addEventListener("click", () => openOrder(order));
    cell(row, "").append(open);
  }
  if (!salesRows.length) cell(table.insertRow(), "Không có đơn phù hợp.", "empty-row").colSpan = 7;
  $("#more-sales").hidden = !salesNext;
}

async function loadSales(append = false) {
  const version = ++salesVersion;
  const source = ordersConnection;
  const live = connected || Boolean(source);
  const params = new URLSearchParams(new FormData($("#sales-filter")));
  const filter = params.toString();
  const continuePaging = append && loadedFilter === filter && salesNext;
  if (continuePaging) params.set("cursor", salesNext);
  $("#sales-status").textContent = "Đang tải đơn bán…";
  $("#more-sales").disabled = true;
  if (!continuePaging) {
    salesRows = [];
    salesNext = "";
    renderSales();
  }
  try {
    let data;
    if (source) {
      data = await requestHostedOrders(source, "/orders", params);
    } else if (connected) {
      data = await api(`/api/sales?${params}`);
    } else {
      const needle = (params.get("query") || "").toLocaleLowerCase().trim();
      const state = params.get("state");
      const historical = params.get("group") === "Historical";
      const filtered = demoOrders.filter((order) =>
        Boolean(order.historical) === historical && (!state || order.state === state) &&
        `${order.title} ${order.buyer} ${order.id}`.toLocaleLowerCase().includes(needle));
      data = {orders:params.get("ascending") === "1" ? filtered.reverse() : filtered, next:null};
    }
    if (version !== salesVersion) return;
    if (continuePaging && data.next && data.next === salesNext) throw new Error("Eldorado trả lại cùng trang đơn.");
    const unique = new Map(salesRows.map((order) => [order.id, order]));
    for (const row of data.orders) unique.set(row.id,row);
    salesRows = [...unique.values()];
    salesNext = data.next;
    loadedFilter = filter;
    renderSales();
    $("#sales-status").textContent = `${number.format(salesRows.length)} đơn đã tải · ${live ? "Seller API" : "Dữ liệu mẫu"}`;
  } catch (error) {
    if (version === salesVersion) $("#sales-status").textContent = error.message;
  } finally {
    if (version === salesVersion) $("#more-sales").disabled = false;
  }
}

function fillOrder(order, reasons) {
  viewedOrder = order;
  $("#order-heading").textContent = order.title;
  $("#order-id").textContent = order.id;
  $("#order-state").replaceChildren(statusPill(order.state));
  const totalAfterFee = order.total?.currency === order.fee?.currency && order.fee && order.total ?
    {currency:order.total.currency, amount:Number(order.total.amount)-Math.abs(Number(order.fee.amount))} : null;
  const values = [
    ["Người mua", order.buyer], ["Ngày đặt", formatOrderDate(order.created)],
    ["Số lượng", order.quantity], ["Hạn giao", formatOrderDate(order.deliveryDue)],
    ["Tổng giá", formatMoney(order.total)], ["Phí người bán", formatMoney(order.fee)],
    ["Giá trừ phí người bán", formatMoney(totalAfterFee)],
  ];
  const fields = $("#order-fields");
  fields.replaceChildren();
  for (const [key, value] of values) {
    const label = document.createElement("dt");
    label.textContent = key;
    const description = document.createElement("dd");
    description.textContent = value ?? "—";
    fields.append(label, description);
  }
  const description = $("#order-description");
  description.hidden = !order.description;
  description.open = false;
  description.querySelector("p").textContent = order.description || "";
  const history = $("#order-history");
  history.hidden = !order.timeline?.length;
  history.open = false;
  history.querySelector("ul").replaceChildren(...(order.timeline || []).map((entry) => {
    const line = document.createElement("li");
    line.textContent = `${stateLabels[entry.state] ?? entry.state} · ${formatOrderDate(entry.date)}`;
    return line;
  }));
  const link = $("#open-eldorado-order");
  link.hidden = !connected && !ordersConnection;
  if (!link.hidden) link.href = `https://www.eldorado.gg/order/${encodeURIComponent(order.id)}`;
  const canUpdate = connected && order.state === "Paid" && !order.historical;
  $("#mark-delivered").hidden = !canUpdate;
  $("#show-cancel").hidden = !canUpdate;
  const cancel = $("#cancel-order");
  cancel.hidden = true;
  if (reasons) cancel.elements.reason.replaceChildren(
    new Option("Chọn lý do…", ""), ...Object.entries(reasons).map(([key,label]) => new Option(label,key)));
}

async function openOrder(row) {
  const version = ++orderVersion;
  const dialog = $("#order-detail");
  const source = ordersConnection;
  const live = connected || Boolean(source);
  $("#order-detail-status").textContent = live ? "Đang tải chi tiết…" : "Dữ liệu mẫu";
  fillOrder({...row, historical: true});
  dialog.showModal();
  if (!live) return;
  try {
    const detail = source ? await requestHostedOrders(source, `/orders/${encodeURIComponent(row.id)}`) :
      await api(`/api/sales/order?id=${encodeURIComponent(row.id)}`);
    if (version !== orderVersion || !dialog.open) return;
    fillOrder(detail.order, detail.reasons);
    $("#order-detail-status").textContent = "";
  } catch (error) {
    if (version === orderVersion) $("#order-detail-status").textContent = error.message;
  }
}

async function submitOrder(action, extra = {}) {
  if (!viewedOrder || !connected) return;
  const wording = action === "deliver" ?
    "Chỉ xác nhận sau khi đã giao đủ hàng trong game. Bạn đã giao xong đơn này?" :
    "Bạn muốn hủy đơn này trên Eldorado?";
  if (!window.confirm(wording)) return;
  const dialog = $("#order-detail");
  const buttons = [...dialog.querySelectorAll("button")];
  const version = orderVersion;
  buttons.forEach((button) => button.disabled = true);
  $("#order-detail-status").textContent = "Đang gửi lên Eldorado…";
  try {
    const order = await api(`/api/sales/${action}`, {id:viewedOrder.id, confirmed:true, ...extra});
    if (version === orderVersion && dialog.open) {
      fillOrder(order);
      $("#order-detail-status").textContent = "Đã tải lại trạng thái từ Eldorado.";
    }
    void loadSales();
  } catch (error) {
    if (version === orderVersion) $("#order-detail-status").textContent = error.message;
  } finally {
    buttons.forEach((button) => button.disabled = false);
  }
}

function demoSummary() {
  const recent = demoOrders.filter((order) => !order.historical);
  const complete = recent.filter((order) => order.state === "Completed");
  const daily = Object.fromEntries(Array.from({length:30}, (_, i) =>
    [currentDate.format(new Date(Date.now() - (29-i)*86400000)), 0]));
  for (const order of complete) daily[currentDate.format(new Date(order.created))]++;
  return {orders:recent.length, completed:complete.length, canceled:1, disputed:0, daily,
    revenue:{USD:String(complete.reduce((sum, order) => sum + order.total.amount,0))}};
}

async function loadOverview() {
  const version = ++overviewVersion;
  const status = $("#overview-status");
  status.hidden = false;
  status.textContent = "Đang tải tổng quan…";
  $("#refresh-overview").disabled = true;
  for (const id of ["gross-sales","completed-sales","dispute-rate","cancel-rate"]) $(`#${id}`).textContent = "—";
  $("#sales-activity").replaceChildren();
  try {
    const summary = connected ? await api("/api/sales/overview") : demoSummary();
    if (version !== overviewVersion) return;
    $("#gross-sales").textContent = Object.entries(summary.revenue)
      .map(([currency,amount]) => formatMoney({currency,amount})).join(" · ") || formatMoney(moneyUsd(0));
    $("#completed-sales").textContent = number.format(summary.completed);
    const percent = new Intl.NumberFormat("vi-VN", {style:"percent",maximumFractionDigits:1});
    $("#dispute-rate").textContent = percent.format(summary.orders ? summary.disputed/summary.orders : 0);
    $("#cancel-rate").textContent = percent.format(summary.orders ? summary.canceled/summary.orders : 0);
    const entries = Object.entries(summary.daily);
    const periods = [];
    for (let start = 0; start < entries.length; start += 7) {
      const slice = entries.slice(start,start+7);
      periods.push({from:slice[0][0], to:slice.at(-1)[0], count:slice.reduce((sum,[,count])=>sum+count,0)});
    }
    const scale = Math.max(1,...periods.map((period)=>period.count));
    for (const {from,to,count} of periods) {
      const row = document.createElement("div");
      row.className = "activity-row";
      const label = document.createElement("span");
      label.textContent = [from,to].map((day)=>justDay.format(new Date(day+"T12:00:00+07:00"))).join(" – ");
      const bar = document.createElement("progress");
      bar.value = count;
      bar.max = scale;
      bar.setAttribute("aria-label", label.textContent);
      const quantity = document.createElement("strong");
      quantity.textContent = number.format(count);
      row.append(label,bar,quantity);
      $("#sales-activity").append(row);
    }
    status.hidden = connected;
    status.textContent = connected ? "" : "Dữ liệu mẫu · kết nối Seller API để xem số liệu của bạn.";
  } catch (error) {
    if (version === overviewVersion) status.textContent = error.message;
  } finally {
    if (version === overviewVersion) $("#refresh-overview").disabled = false;
  }
}

function updateInvoiceUI() {
  $("#invoice-form button").disabled = !connected;
  $("#invoice-status").textContent = connected ? "" : "Kết nối Seller API để tải hóa đơn.";
}

$("#sales-filter").addEventListener("submit", (event) => { event.preventDefault(); void loadSales(); });
$("#sales-filter").elements.state.addEventListener("change", () => loadSales());
$("#refresh-sales").addEventListener("click", () => loadSales());
$("#more-sales").addEventListener("click", () => loadSales(true));
if (pagesMode) {
  const dialog = $("#sales-credentials");
  const form = $("#sales-connect-form");
  const submit = form.querySelector(".primary");
  const status = $("#sales-connect-status");
  const connect = $("#connect-sales");
  const disconnect = $("#disconnect-sales");
  connect.hidden = false;
  connect.addEventListener("click", () => {
    status.textContent = "";
    dialog.showModal();
  });
  dialog.addEventListener("close", () => form.elements.key.value = "");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const endpoint = new URL(form.elements.endpoint.value.trim());
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
        endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
      status.textContent = "Nhập địa chỉ HTTPS gốc của Worker.";
      return;
    }
    const candidate = {origin:endpoint.origin, key:form.elements.key.value.trim()};
    submit.disabled = true;
    status.textContent = "Đang kiểm tra kết nối…";
    try {
      await requestHostedOrders(candidate, "/connection");
      if (!dialog.open) return;
      ordersConnection = candidate;
      connect.textContent = "Đổi kết nối";
      disconnect.hidden = false;
      dialog.close();
      await loadSales();
    } catch (error) {
      if (dialog.open) status.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
  disconnect.addEventListener("click", () => {
    ordersConnection = undefined;
    orderVersion++;
    viewedOrder = undefined;
    $("#order-detail").close();
    connect.textContent = "Kết nối đơn hàng";
    disconnect.hidden = true;
    form.reset();
    void loadSales();
  });
}
$("#refresh-overview").addEventListener("click", loadOverview);
$("#mark-delivered").addEventListener("click", () => submitOrder("deliver"));
$("#show-cancel").addEventListener("click", () => { $("#cancel-order").hidden = false; });
$("#cancel-order").addEventListener("submit", (event) => {
  event.preventDefault();
  void submitOrder("cancel", Object.fromEntries(new FormData(event.currentTarget)));
});
$("#order-detail").addEventListener("cancel", (event) => {
  if ($("#mark-delivered").disabled) event.preventDefault();
});
$("#invoice-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!connected) return;
  const form = event.currentTarget;
  const button = form.querySelector("button");
  const status = $("#invoice-status");
  button.disabled = true;
  status.textContent = "Đang yêu cầu hóa đơn…";
  try {
    const response = await fetch(`/api/sales/invoice?${new URLSearchParams(new FormData(form))}`);
    if (!response.ok) throw new Error((await response.json()).error || "Không tải được hóa đơn.");
    const url = URL.createObjectURL(await response.blob());
    const download = document.createElement("a");
    download.href = url;
    download.download = "eldorado-invoice.pdf";
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url),1000);
    status.textContent = "Đã nhận hóa đơn từ Eldorado.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
document.addEventListener("seller-view", ({detail}) => {
  if (detail === "sales") void loadSales();
  if (detail === "overview") void loadOverview();
  if (detail === "finance") updateInvoiceUI();
});
document.addEventListener("seller-connection", () => {
  if (!$("#overview").hidden) void loadOverview();
  if (!$("#sales").hidden) void loadSales();
  updateInvoiceUI();
});

const invoiceDates = $("#invoice-form").elements;
invoiceDates.from.value = currentDate.format(new Date(Date.now()-29*86400000));
invoiceDates.to.value = currentDate.format(new Date());
updateInvoiceUI();
if (new URLSearchParams(location.search).has("desktop") && !pagesMode) {
  document.body.classList.add("desktop-mode");
  document.title = "Eldorado Desk";
  $('[data-view="overview"]').click();
}

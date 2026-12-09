"use strict";

const $ = (selector) => document.querySelector(selector);
const statuses = {Active:"Đang bán", Paused:"Tạm dừng", Offline:"Ngoại tuyến", Closed:"Đã đóng"};
const results = {sending:"Đang gửi", created:"Đã đăng", skipped:"Đã đăng trước đó", rejected:"Bị từ chối", uncertain:"Cần kiểm tra"};
const currency = new Intl.NumberFormat("vi-VN", {style:"currency", currency:"USD"});
const number = new Intl.NumberFormat("vi-VN");
const demo = [
  {id:"demo-1", title:"Dragon Cannelloni · Cursed 2.20 B/s", item:"Dragon Cannelloni", price:34.66, quantity:10, state:"Active"},
  {id:"demo-2", title:"Garama and Madundung · Rainbow 925 M/s", item:"Garama and Madundung", price:6.67, quantity:3, state:"Active"},
  {id:"demo-3", title:"Kraken · 200 M/s", item:"Kraken", price:46.64, quantity:10, state:"Active"},
  {id:"demo-4", title:"Cerberus · Gold 1.2 B/s", item:"Cerberus", price:5.32, quantity:0, state:"Paused"},
  {id:"demo-5", title:"Dragon Cannelloni · Rainbow 2.5 B/s", item:"Dragon Cannelloni", price:33.33, quantity:5, state:"Paused"},
];
let connected = false;
let inventory = demo;
let editing;
let csvText = "";
let staged = [];
let events = new Map();
let running = false;

async function api(path, body) {
  const options = body === undefined ? {} : {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
  };
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Yêu cầu thất bại.");
  return data;
}

function notice(message, error = false) {
  const el = $("#notice");
  el.textContent = message;
  el.hidden = !message;
  el.classList.toggle("error", error);
}

function cell(row, text, className) {
  const td = row.insertCell();
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

function setConnected(value) {
  connected = value;
  $("#connection").textContent = value ? "Đã kết nối Eldorado" : "Chưa kết nối";
  $(".rail-foot").classList.toggle("connected", value);
  $("#connect").textContent = value ? "Đổi kết nối" : "Kết nối Seller API";
  $("#publish").disabled = !value || !staged.length || running;
}

function renderInventory() {
  const active = inventory.filter((offer) => offer.state === "Active");
  $("#active").textContent = number.format(active.length);
  $("#stock").textContent = number.format(active.reduce((sum, offer) => sum + offer.quantity, 0));
  $("#paused").textContent = number.format(inventory.filter((offer) => offer.state === "Paused").length);
  const search = $("#search").value.trim().toLocaleLowerCase();
  const filter = $("#filter").value;
  const matching = inventory.filter((offer) =>
    `${offer.title} ${offer.item}`.toLocaleLowerCase().includes(search) &&
    (!filter || (filter === "empty" ? offer.quantity === 0 : offer.state === filter)));
  $("#count").textContent = `${matching.length} / ${inventory.length} offer${connected ? "" : " · Dữ liệu mẫu"}`;
  const table = $("#offers");
  table.replaceChildren();
  for (const offer of matching) {
    const row = table.insertRow();
    const title = cell(row, offer.title || offer.item || "Offer");
    if (offer.item) {
      const detail = document.createElement("small");
      detail.textContent = offer.item;
      title.append(detail);
    }
    const status = document.createElement("span");
    status.className = `pill ${offer.quantity ? offer.state.toLowerCase() : "empty"}`;
    status.textContent = offer.quantity ? (statuses[offer.state] ?? offer.state) : "Hết hàng";
    cell(row, "").append(status);
    cell(row, currency.format(offer.price));
    cell(row, number.format(offer.quantity));
    const action = document.createElement("button");
    action.textContent = "Chỉnh offer";
    action.addEventListener("click", () => {
      editing = {...offer, description: offer.description || ""};
      const form = $("#edit-form");
      for (const field of ["title", "price", "quantity", "description"]) {
        form.elements[field].value = editing[field];
      }
      $("#edit-context").textContent = connected ? (offer.item || "Steal a Brainrot") : "Dữ liệu mẫu";
      $("#edit-error").hidden = true;
      const link = $("#edit-on-eldorado");
      link.hidden = !offer.editUrl;
      if (offer.editUrl) link.href = offer.editUrl;
      $("#edit-offer").showModal();
    });
    cell(row, "").append(action);
  }
  if (!matching.length) {
    const empty = cell(table.insertRow(), "Không có offer phù hợp.", "empty-row");
    empty.colSpan = 5;
  }
}

async function refresh() {
  if (!connected) {
    renderInventory();
    return;
  }
  $("#refresh").disabled = true;
  try {
    inventory = await api("/api/inventory");
    renderInventory();
    notice(`Đã tải ${inventory.length} offer từ Eldorado.`);
  } finally {
    $("#refresh").disabled = false;
  }
}

function renderPreview() {
  $("#preview").hidden = !staged.length;
  $("#preview-title").textContent = `Xem trước ${staged.length} offer`;
  $("#publish").disabled = !connected || !staged.length || running;
  const table = $("#preview-rows");
  table.replaceChildren();
  for (const offer of staged) {
    const row = table.insertRow();
    const event = events.get(offer.sku);
    cell(row, offer.sku);
    cell(row, offer.title);
    cell(row, currency.format(offer.price));
    cell(row, number.format(offer.quantity));
    const result = cell(row, event ? results[event.status] : "Sẵn sàng");
    if (event?.offer_id) result.title = event.offer_id;
  }
}

async function followBatch() {
  try {
    const job = await api("/api/status");
    running = job.running;
    events = new Map(job.events.map((event) => [event.sku, event]));
    renderPreview();
    if (running) {
      setTimeout(followBatch, 850);
    } else if (job.error) {
      notice(job.error, true);
    } else {
      const total = [...events.values()].filter((event) => event.status === "created").length;
      if (staged.length) notice(`Đã đăng ${total} offer mới.`);
      $("#publish").disabled = true;
    }
  } catch (error) {
    notice(error.message, true);
    setTimeout(followBatch, 2000);
  }
}

document.querySelectorAll("[data-view]").forEach((tab) => tab.addEventListener("click", () => {
  document.querySelectorAll("[data-view]").forEach((other) => other.removeAttribute("aria-current"));
  tab.setAttribute("aria-current", "page");
  for (const id of ["inventory", "batch"]) $(`#${id}`).hidden = id !== tab.dataset.view;
  notice("");
}));
document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click",
  () => $(`#${button.dataset.close}`).close()));
$("#search").addEventListener("input", renderInventory);
$("#filter").addEventListener("change", renderInventory);
$("#refresh").addEventListener("click", () => refresh().catch((error) => notice(error.message, true)));
$("#connect").addEventListener("click", () => $("#credentials").showModal());
$("#connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector(".primary");
  button.disabled = true;
  try {
    await api("/api/connect", Object.fromEntries(new FormData(form)));
    form.reset();
    $("#credentials").close();
    inventory = [];
    setConnected(true);
    renderInventory();
    await refresh();
  } catch (error) {
    if ($("#credentials").open) {
      form.elements.clientSecret.value = "";
      $("#credentials").close();
    }
    notice(error.message, true);
  } finally {
    button.disabled = false;
  }
});
$("#edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const errorText = $("#edit-error");
  errorText.hidden = true;
  const before = {};
  const changes = {};
  for (const field of ["title", "price", "quantity", "description"]) {
    const input = form.elements[field];
    const value = input.type === "number" ? input.valueAsNumber : input.value;
    if (value !== editing[field]) {
      before[field] = editing[field];
      changes[field] = value;
    }
  }
  const dialog = $("#edit-offer");
  if (!Object.keys(changes).length) {
    dialog.close();
    return;
  }
  const controls = [...form.querySelectorAll("button, input, textarea")];
  controls.forEach((control) => control.disabled = true);
  const offer = editing;
  try {
    const result = connected ? await api("/api/edit-offer", {id:offer.id, changes, before}) : {...offer, ...changes};
    inventory = inventory.map((row) => row.id === offer.id ? result : row);
    dialog.close();
    renderInventory();
    notice(connected ? "Đã lưu thay đổi trên Eldorado." : "Đã cập nhật dòng mẫu.");
  } catch (error) {
    errorText.textContent = error.message;
    errorText.hidden = false;
  } finally {
    controls.forEach((control) => control.disabled = false);
  }
});
$("#edit-offer").addEventListener("cancel", (event) => {
  if ($("#edit-form .primary").disabled) event.preventDefault();
});
$("#file").addEventListener("change", () => {
  if (!running) {
    staged = [];
    renderPreview();
  }
});
$("#preview-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (running) return notice("Đợi lô đang đăng hoàn tất.");
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    const file = $("#file").files[0];
    if (file.size > 10_000_000) throw new Error("File CSV phải nhỏ hơn 10 MB.");
    const content = await file.text();
    staged = await api("/api/preview", {csv:content});
    csvText = content;
    events.clear();
    renderPreview();
    notice(connected ? "" : "Kết nối Seller API để đăng offer.");
  } catch (error) {
    staged = [];
    renderPreview();
    notice(error.message, true);
  } finally {
    button.disabled = false;
  }
});
$("#publish").addEventListener("click", async () => {
  if (!window.confirm(`Đăng ${staged.length} offer vào cửa hàng Eldorado?`)) return;
  $("#publish").disabled = true;
  try {
    await api("/api/publish", {csv:csvText});
    notice("Đang đăng lô offer…");
    followBatch();
  } catch (error) {
    $("#publish").disabled = false;
    notice(error.message, true);
  }
});

renderInventory();
api("/api/status").then((job) => {
  setConnected(job.connected);
  if (connected) {
    inventory = [];
    renderInventory();
    refresh().catch((error) => notice(error.message, true));
  }
  if (job.running) followBatch();
}).catch((error) => notice(error.message, true));

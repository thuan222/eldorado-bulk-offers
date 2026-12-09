"use strict";

const $ = (selector) => document.querySelector(selector);
const pagesMode = location.hostname.endsWith(".github.io");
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
let offerCatalog;
let detailsReady = false;
const changingState = new Set();
const emptySettings = {
  itemId:"", traits:[], mutation:"", incomeRange:"", incomeValue:null, deliveryTime:"Minute20", discounts:[]
};

async function api(path, body) {
  if (pagesMode && path === "/api/status") return {connected:false, running:false, events:[]};
  if (pagesMode && path === "/api/preview") return previewCsv(body.csv);
  if (pagesMode && path !== "/api/offer-catalog") throw new Error("Chức năng này cần máy chủ Seller API.");
  if (pagesMode) path = "./catalog.json";
  const options = body === undefined ? {} : {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
  };
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Yêu cầu thất bại.");
  return data;
}

function previewCsv(csv) {
  const data = csv.replace(/^\uFEFF/, "");
  const pattern = /("(?:[^"]|"")*"|[^,"\r\n]*)(,|\r\n|\n|\r|$)/gy;
  const rows = [];
  let row = [];
  while (pattern.lastIndex < data.length) {
    const match = pattern.exec(data);
    if (!match || !match[0]) throw new Error("CSV có dấu ngoặc kép hoặc dấu phân cách không hợp lệ.");
    row.push(match[1].startsWith('"') ? match[1].slice(1, -1).replaceAll('""', '"') : match[1]);
    if (match[2] !== ",") {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push([...row, ""]);
  const headers = rows.shift() || [];
  const skuColumn = headers.indexOf("sku");
  const payloadColumn = headers.indexOf("payload_json");
  if (headers.length !== 2 || skuColumn < 0 || payloadColumn < 0) {
    throw new Error("CSV phải có đúng hai cột sku,payload_json.");
  }
  const seen = new Set();
  const offers = [];
  for (const [index, fields] of rows.entries()) {
    if (fields.length === 1 && fields[0] === "") continue;
    try {
      const sku = fields[skuColumn]?.trim();
      const payload = JSON.parse(fields[payloadColumn] ?? "");
      const game = payload.augmentedGame;
      const details = payload.details;
      const {quantity, minQuantity, pricePerUnit} = details.pricing;
      if (fields.length !== 2 || !sku || seen.has(sku) || game.gameId !== "259"
          || game.category !== "CustomItem" || !game.tradeEnvironmentId
          || typeof details.offerTitle !== "string" || !details.offerTitle.trim()
          || details.offerTitle.trim().length > 160 || !Number.isInteger(quantity)
          || !Number.isInteger(minQuantity) || minQuantity < 1 || quantity < minQuantity
          || quantity > 2147483647 || !Number.isFinite(pricePerUnit.amount)
          || pricePerUnit.amount <= 0 || pricePerUnit.currency !== "USD") {
        throw new Error();
      }
      seen.add(sku);
      offers.push({sku, title:details.offerTitle, quantity, price:pricePerUnit.amount});
    } catch {
      throw new Error(`Dòng ${index + 2} có SKU trùng hoặc dữ liệu offer không hợp lệ.`);
    }
  }
  if (!offers.length) throw new Error("CSV chưa có offer.");
  return offers;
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
    status.className = `pill ${offer.state.toLowerCase()}`;
    status.textContent = statuses[offer.state] ?? offer.state;
    cell(row, "").append(status);
    cell(row, currency.format(offer.price));
    cell(row, number.format(offer.quantity));
    const action = document.createElement("button");
    action.textContent = "Chỉnh offer";
    action.disabled = changingState.has(offer.id);
    action.addEventListener("click", () => {
      editing = {...offer, description: offer.description || "", settings: offer.settings || emptySettings};
      const form = $("#edit-form");
      for (const field of ["title", "price", "quantity", "description"]) {
        form.elements[field].value = editing[field];
      }
      $("#edit-context").textContent = connected ? (offer.item || "Steal a Brainrot") : "Dữ liệu mẫu";
      $("#edit-error").hidden = true;
      const link = $("#edit-on-eldorado");
      link.hidden = !offer.editUrl;
      $("#native-edit-note").hidden = !offer.editUrl;
      if (offer.editUrl) link.href = offer.editUrl;
      detailsReady = false;
      $("#item-details").disabled = true;
      $("#catalog-status").hidden = true;
      $(".edit-section").open = false;
      $("#edit-offer").showModal();
    });
    const actions = document.createElement("div");
    actions.className = "row-actions";
    actions.append(action);
    if (offer.state === "Active" || offer.state === "Paused") {
      const next = offer.state === "Paused" ? "Active" : "Paused";
      const toggle = document.createElement("button");
      toggle.textContent = changingState.has(offer.id) ? "Đang cập nhật…" : next === "Active" ? "Bật bán" : "Tạm dừng";
      toggle.className = next === "Active" ? "resume-offer" : "pause-offer";
      toggle.disabled = changingState.has(offer.id);
      toggle.addEventListener("click", () => changeOfferState(offer, next));
      actions.append(toggle);
    }
    cell(row, "").append(actions);
  }
  if (!matching.length) {
    const empty = cell(table.insertRow(), "Không có offer phù hợp.", "empty-row");
    empty.colSpan = 5;
  }
}

async function changeOfferState(offer, state) {
  changingState.add(offer.id);
  renderInventory();
  try {
    const updated = connected ? await api("/api/offer-state", {id:offer.id, state}) : {...offer, state};
    inventory = inventory.map((row) => row.id === updated.id ? updated : row);
    const status = statuses[updated.state] ?? updated.state;
    notice(connected ? `Trạng thái trên Eldorado: ${status}.` : `Dòng mẫu: ${status}.`);
  } catch (error) {
    notice(`${error.message} Bấm Làm mới để kiểm tra trạng thái.`, true);
  } finally {
    changingState.delete(offer.id);
    renderInventory();
  }
}

function selectOptions(select, options, value, placeholder = "Chọn…") {
  const entries = [new Option(placeholder, ""), ...options.map(({id, name}) => new Option(name, id))];
  if (value && !options.some((entry) => entry.id === value)) entries.push(new Option(value, value));
  select.replaceChildren(...entries);
  select.value = value;
}

function fillItemChoices(itemId) {
  const item = offerCatalog.items.find((row) => row.id === itemId);
  const type = $("#item-type");
  const rarity = $("#item-rarity");
  const names = $("#item-name");
  const labels = (list) => [...new Set(list.filter(Boolean))].map((name) => ({id:name, name}));
  const selectedType = item?.path[0] || type.value;
  const selectedRarity = item?.path[1] || rarity.value;
  const categories = offerCatalog.items.filter((row) => row.path[0] === selectedType);
  const matches = categories.filter((row) => row.path[1] === selectedRarity);
  selectOptions(type, labels(offerCatalog.items.map((row) => row.path[0])), selectedType);
  selectOptions(rarity, labels(categories.map((row) => row.path[1])), selectedRarity);
  selectOptions(names, matches.map((row) => ({id:row.id, name:row.path.at(-1)})), itemId || "");
}

function syncIncomeUnit() {
  const label = $("#item-range").selectedOptions[0]?.text || "";
  const unit = label.match(/[KMB]\/s$/)?.[0] || "";
  const factor = {"K/s":1000, "M/s":1e6, "B/s":1e9}[unit] || 1;
  const input = $("#item-income");
  if (input.value) input.value = input.valueAsNumber * Number(input.dataset.factor || 1) / factor;
  input.dataset.factor = factor;
  $("#income-unit").textContent = unit ? `(${unit})` : "";
}

function addDiscount(discount = {}) {
  const row = document.createElement("div");
  row.className = "discount-row";
  for (const [key, labelText, max] of [["quantity", "Từ số lượng", 2147483647], ["percentage", "Giảm (%)", 99]]) {
    const label = document.createElement("label");
    label.textContent = labelText;
    const field = document.createElement("input");
    field.type = "number";
    field.min = 1;
    field.max = max;
    field.step = 1;
    field.required = true;
    field.dataset.key = key;
    field.value = discount[key] ?? "";
    label.append(field);
    row.append(label);
  }
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Xóa";
  remove.setAttribute("aria-label", "Xóa mức chiết khấu");
  remove.addEventListener("click", () => row.remove());
  row.append(remove);
  $("#discount-rows").append(row);
}

function renderTraits(chosen) {
  const traits = new Map(offerCatalog.traits.map(({id, name}) => [id, name]));
  for (const id of chosen) if (!traits.has(id)) traits.set(id, id);
  const list = $("#trait-options");
  list.replaceChildren();
  for (const [id, name] of traits) {
    const label = document.createElement("label");
    const check = document.createElement("input");
    check.type = "checkbox";
    check.value = id;
    check.checked = chosen.includes(id);
    label.append(check, name);
    list.append(label);
  }
  $("#trait-filter").value = "";
  $("#traits-count").textContent = `· ${chosen.length} đã chọn`;
}

async function openDetails() {
  if (!$(".edit-section").open || detailsReady || !editing) return;
  const offer = editing;
  const status = $("#catalog-status");
  status.textContent = "Đang tải danh mục Eldorado…";
  status.hidden = false;
  try {
    offerCatalog ||= await api("/api/offer-catalog");
    if (editing !== offer || !$("#edit-offer").open) return;
    const settings = offer.settings;
    $("#item-type").value = "";
    $("#item-rarity").value = "";
    fillItemChoices(settings.itemId);
    selectOptions($("#item-mutation"), offerCatalog.mutation, settings.mutation);
    selectOptions($("#item-range"), offerCatalog.incomeRange, settings.incomeRange);
    const income = $("#item-income");
    income.value = "";
    syncIncomeUnit();
    if (settings.incomeValue !== null) income.value = settings.incomeValue / Number(income.dataset.factor);
    const methods = Object.entries(offerCatalog.delivery).map(([id, name]) => ({id, name}));
    const delivery = $("#delivery-time");
    const automated = ["Automated", "Instant"].includes(settings.deliveryTime);
    selectOptions(delivery, automated ? [{id:settings.deliveryTime, name:"Giao tự động · chỉnh trên Eldorado"}] : methods,
      settings.deliveryTime);
    delivery.disabled = automated;
    renderTraits(settings.traits);
    $("#discount-rows").replaceChildren();
    settings.discounts.forEach(addDiscount);
    $("#item-details").disabled = false;
    detailsReady = true;
    status.hidden = true;
  } catch (error) {
    if (editing === offer) status.textContent = error.message;
  }
}

function readSettings() {
  const income = $("#item-income");
  return {
    itemId: $("#item-name").value,
    traits: [...document.querySelectorAll("#trait-options input:checked")].map((field) => field.value).sort(),
    mutation: $("#item-mutation").value,
    incomeRange: $("#item-range").value,
    incomeValue: income.value ? Math.round(income.valueAsNumber * Number(income.dataset.factor)) : null,
    deliveryTime: $("#delivery-time").value,
    discounts: [...document.querySelectorAll(".discount-row")].map((row) =>
      Object.fromEntries([...row.querySelectorAll("input")].map((field) => [field.dataset.key, field.valueAsNumber]))),
  };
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
$(".edit-section").addEventListener("toggle", openDetails);
$("#item-type").addEventListener("change", () => {
  $("#item-rarity").value = "";
  fillItemChoices("");
});
$("#item-rarity").addEventListener("change", () => fillItemChoices(""));
$("#item-range").addEventListener("change", syncIncomeUnit);
$("#add-discount").addEventListener("click", () => addDiscount());
$("#trait-options").addEventListener("change", () => {
  $("#traits-count").textContent = `· ${document.querySelectorAll("#trait-options input:checked").length} đã chọn`;
});
$("#trait-filter").addEventListener("input", (event) => {
  const query = event.target.value.trim().toLowerCase();
  for (const label of $("#trait-options").children) {
    label.hidden = !label.textContent.toLowerCase().includes(query);
  }
});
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
  if (detailsReady) {
    const settings = readSettings();
    const hasEdits = Object.keys(settings).some((key) =>
      JSON.stringify(settings[key]) !== JSON.stringify(editing.settings[key]));
    if (hasEdits) {
      before.settings = editing.settings;
      changes.settings = settings;
    }
  }
  const dialog = $("#edit-offer");
  if (!Object.keys(changes).length) {
    dialog.close();
    return;
  }
  const controls = [...form.querySelectorAll("button, input, select, textarea")].filter((control) => !control.disabled);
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
$("#edit-form").addEventListener("invalid", (event) => {
  if (event.target.closest("#item-details")) $(".edit-section").open = true;
}, true);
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
    notice(connected ? "" : pagesMode ? "Đã xem trước file. Dữ liệu vẫn ở trong trình duyệt." : "Kết nối Seller API để đăng offer.");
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

if (pagesMode) {
  $("#connect").hidden = true;
  $("#hosting-note").hidden = false;
  $("#pages-upload-note").hidden = false;
}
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

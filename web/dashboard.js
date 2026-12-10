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
let uploadingPhotos = false;
const selectedPhotos = new Map();
const uploadedPhotos = new Map();
const photoErrors = new Map();
let offerCatalog;
let detailsReady = false;
const changingState = new Set();
const selectedOffers = new Set();
let changingSelection = false;
let loadingInventory = false;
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
      const photoReady = ["smallImage", "largeImage", "originalSizeImage"].some((key) =>
        typeof details.mainOfferImage?.[key] === "string" && details.mainOfferImage[key].trim());
      offers.push({sku, title:details.offerTitle, quantity, price:pricePerUnit.amount, photoReady});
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
  if (value !== connected) selectedOffers.clear();
  connected = value;
  $("#connection").textContent = value ? "Đã kết nối Eldorado" : "Chưa kết nối";
  $(".rail-foot").classList.toggle("connected", value);
  $("#connect").textContent = value ? "Đổi kết nối" : "Kết nối Seller API";
  $("#settings-connect").hidden = pagesMode;
  $("#settings-connect").textContent = $("#connect").textContent;
  $("#settings-connection").textContent = pagesMode ? "Mở Đơn hàng để kết nối Seller API qua Worker." :
    value ? "Đã kết nối Eldorado trong phiên này." : "Chưa kết nối Eldorado.";
  updatePublishButton();
  document.dispatchEvent(new CustomEvent("seller-connection"));
}

function updatePublishButton() {
  const missing = staged.filter((offer) => !offer.photoReady && !uploadedPhotos.has(offer.sku) && !selectedPhotos.has(offer.sku)).length;
  const pending = selectedPhotos.size;
  $("#publish").disabled = !connected || !staged.length || running || uploadingPhotos || missing > 0 || pending > 0;
  const upload = $("#upload-photos");
  upload.hidden = pagesMode;
  upload.disabled = !connected || running || uploadingPhotos || !pending;
  upload.textContent = uploadingPhotos ? "Đang tải ảnh…" : pending ? `Tải ảnh đã chọn (${pending})` : "Tải ảnh đã chọn";
  const photoNote = $("#preview-photo-note");
  photoNote.hidden = !missing && !pending;
  photoNote.textContent = pagesMode ?
    (pending ? "Ảnh đã chọn ở lại trên máy bạn trong bản xem thử." : `${missing} offer thiếu ảnh chính. Dùng dashboard cục bộ để tải ảnh.`) :
    `${missing ? `${missing} offer chưa có ảnh trên Eldorado. ` : ""}Chọn ảnh cho từng dòng rồi bấm Tải ảnh đã chọn.`;
}

function clearPhotos() {
  selectedPhotos.clear();
  uploadedPhotos.clear();
  photoErrors.clear();
}

function photoCell(row, offer) {
  const group = document.createElement("div");
  group.className = "offer-photo";
  const pending = selectedPhotos.get(offer.sku);
  const uploaded = uploadedPhotos.get(offer.sku);
  const status = document.createElement("small");
  status.textContent = photoErrors.get(offer.sku) || (pending ? pending.name :
    uploaded ? "Đã tải lên" : offer.photoReady ? "Có ảnh trong CSV" : "Thiếu ảnh chính");
  group.append(status);
  if (!pagesMode) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".jpg,.jpeg,.png,.heic,image/jpeg,image/png,image/heic";
    input.setAttribute("aria-label", `Ảnh chính cho ${offer.sku}`);
    input.disabled = running || uploadingPhotos || ["created", "skipped"].includes(events.get(offer.sku)?.status);
    input.addEventListener("change", () => {
      const file = input.files[0];
      if (!file) return;
      if (!file.size || file.size > 10 * 1024 * 1024 || !/\.(?:jpe?g|png|heic)$/i.test(file.name)) {
        notice("Chọn ảnh JPEG, PNG hoặc HEIC có dung lượng tối đa 10 MB.", true);
        input.value = "";
        return;
      }
      selectedPhotos.set(offer.sku, file);
      uploadedPhotos.delete(offer.sku);
      photoErrors.delete(offer.sku);
      renderPreview();
    });
    group.append(input);
    if (pending) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Bỏ ảnh đã chọn";
      remove.disabled = uploadingPhotos;
      remove.addEventListener("click", () => {
        selectedPhotos.delete(offer.sku);
        photoErrors.delete(offer.sku);
        renderPreview();
      });
      group.append(remove);
    }
  }
  cell(row, "").append(group);
}

async function uploadSelectedPhotos() {
  if (!connected || uploadingPhotos || running || !selectedPhotos.size) return;
  uploadingPhotos = true;
  $("#connect").disabled = true;
  $("#file").disabled = true;
  photoErrors.clear();
  renderPreview();
  const batch = [...selectedPhotos];
  let count = 0;
  let denied = "";
  try {
    for (const [sku, file] of batch) {
      notice(`Đang tải ảnh · ${count + photoErrors.size + 1}/${batch.length}`);
      try {
        const response = await fetch("/api/offer-photo", {
          method:"POST", headers:{"Content-Type":"application/octet-stream"}, body:file,
        });
        const data = await response.json();
        if (response.status === 403) {
          denied = data.error || "Eldorado từ chối quyền tải ảnh.";
          photoErrors.set(sku, denied);
          break;
        }
        if (!response.ok) throw new Error(data.error || "Không tải được ảnh.");
        uploadedPhotos.set(sku, data);
        selectedPhotos.delete(sku);
        count++;
      } catch (error) {
        photoErrors.set(sku, error.message);
      }
    }
    notice(denied || `Đã tải ${count}/${batch.length} ảnh lên Eldorado.`, count !== batch.length);
  } finally {
    uploadingPhotos = false;
    $("#connect").disabled = false;
    $("#file").disabled = false;
    renderPreview();
  }
}

function matchingOffers() {
  const search = $("#search").value.trim().toLocaleLowerCase();
  const filter = $("#filter").value;
  return inventory.filter((offer) =>
    `${offer.title} ${offer.item}`.toLocaleLowerCase().includes(search) &&
    (!filter || (filter === "empty" ? offer.quantity === 0 : offer.state === filter)));
}

function canSelect(offer) {
  return offer.state === "Active" || offer.state === "Paused";
}

function updateSelection(matching = matchingOffers()) {
  const visible = matching.filter(canSelect);
  const selected = inventory.filter((offer) => canSelect(offer) && selectedOffers.has(offer.id));
  const hidden = selected.length - visible.filter((offer) => selectedOffers.has(offer.id)).length;
  const count = $("#selection-count");
  const header = $("#select-visible");
  const visibleCount = visible.length - visible.filter((offer) => !selectedOffers.has(offer.id)).length;
  header.checked = visibleCount > 0 && visibleCount === visible.length;
  header.indeterminate = visibleCount > 0 && visibleCount < visible.length;
  header.disabled = changingSelection || !visible.length;
  $("#selection-bar").hidden = !selected.length && !changingSelection;
  if (!changingSelection) {
    count.textContent = `Đã chọn ${number.format(selected.length)} offer${hidden ? ` · ${number.format(hidden)} ngoài bộ lọc` : ""}`;
  }
  const active = selected.filter((offer) => offer.state === "Active").length;
  const paused = selected.length - active;
  $("#pause-selected").textContent = `Tạm dừng đã chọn (${number.format(active)})`;
  $("#resume-selected").textContent = `Bật bán đã chọn (${number.format(paused)})`;
  const blocked = changingSelection || changingState.size > 0 || loadingInventory;
  $("#pause-selected").disabled = blocked || !active;
  $("#resume-selected").disabled = blocked || !paused;
  $("#clear-selection").disabled = changingSelection;
}

function renderInventory() {
  const active = inventory.filter((offer) => offer.state === "Active");
  $("#active").textContent = number.format(active.length);
  $("#stock").textContent = number.format(active.reduce((sum, offer) => sum + offer.quantity, 0));
  $("#paused").textContent = number.format(inventory.filter((offer) => offer.state === "Paused").length);
  const ids = new Set(inventory.filter(canSelect).map((offer) => offer.id));
  for (const id of selectedOffers) if (!ids.has(id)) selectedOffers.delete(id);
  const matching = matchingOffers();
  $("#count").textContent = `${matching.length} / ${inventory.length} offer${connected ? "" : " · Dữ liệu mẫu"}`;
  const table = $("#offers");
  table.replaceChildren();
  for (const offer of matching) {
    const row = table.insertRow();
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "offer-checkbox";
    checkbox.dataset.offerId = offer.id;
    checkbox.setAttribute("aria-label", `Chọn ${offer.title || offer.item || "offer"}`);
    checkbox.disabled = changingSelection || !canSelect(offer);
    checkbox.checked = selectedOffers.has(offer.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedOffers.add(offer.id);
      else selectedOffers.delete(offer.id);
      updateSelection();
    });
    cell(row, "", "check-cell").append(checkbox);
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
    action.disabled = changingSelection || loadingInventory || changingState.has(offer.id);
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
    if (canSelect(offer)) {
      const next = offer.state === "Paused" ? "Active" : "Paused";
      const toggle = document.createElement("button");
      toggle.textContent = changingState.has(offer.id) ? "Đang cập nhật…" : next === "Active" ? "Bật bán" : "Tạm dừng";
      toggle.className = next === "Active" ? "resume-offer" : "pause-offer";
      toggle.disabled = changingSelection || loadingInventory || changingState.has(offer.id);
      toggle.addEventListener("click", () => changeOfferState(offer, next));
      actions.append(toggle);
    }
    cell(row, "").append(actions);
  }
  if (!matching.length) {
    const empty = cell(table.insertRow(), "Không có offer phù hợp.", "empty-row");
    empty.colSpan = 6;
  }
  updateSelection(matching);
}

async function updateOfferState(offer, state) {
  const updated = connected ? await api("/api/offer-state", {id:offer.id, state}) : {...offer, state};
  inventory = inventory.map((row) => row.id === updated.id ? updated : row);
  return updated;
}

async function changeOfferState(offer, state) {
  changingState.add(offer.id);
  renderInventory();
  try {
    const updated = await updateOfferState(offer, state);
    const status = statuses[updated.state] ?? updated.state;
    notice(connected ? `Trạng thái trên Eldorado: ${status}.` : `Dòng mẫu: ${status}.`);
  } catch (error) {
    notice(`${error.message} Bấm Làm mới để kiểm tra trạng thái.`, true);
  } finally {
    changingState.delete(offer.id);
    renderInventory();
  }
}

async function changeSelectedOffers(state) {
  const from = state === "Paused" ? "Active" : "Paused";
  const action = state === "Paused" ? "Tạm dừng" : "Bật bán";
  const targets = inventory.filter((offer) => selectedOffers.has(offer.id) && offer.state === from);
  if (!targets.length || changingSelection || changingState.size || loadingInventory) return;
  if (connected && !window.confirm(`${action} ${targets.length} offer đã chọn trên Eldorado?`)) return;
  changingSelection = true;
  $("#refresh").disabled = true;
  $("#connect").disabled = true;
  $("#selection-errors").hidden = true;
  renderInventory();
  const errors = [];
  let done = 0;
  let tried = 0;
  for (const offer of targets) {
    tried++;
    $("#selection-count").textContent = `${action} · ${number.format(tried)}/${number.format(targets.length)}`;
    try {
      const updated = await updateOfferState(offer, state);
      if (updated.state !== state) throw new Error(`Eldorado báo ${statuses[updated.state] ?? updated.state}.`);
      selectedOffers.delete(offer.id);
      done++;
    } catch (error) {
      errors.push(`${offer.title || offer.item || offer.id} — ${error.message}`);
      if (/HTTP (401|403|429)\b/.test(error.message)) break;
    }
  }
  changingSelection = false;
  $("#refresh").disabled = false;
  $("#connect").disabled = false;
  renderInventory();
  if (errors.length) {
    $("#selection-errors-title").textContent = `${errors.length} offer chưa xác nhận đổi trạng thái`;
    $("#selection-errors-list").replaceChildren(...errors.map((message) => {
      const item = document.createElement("li");
      item.textContent = message;
      return item;
    }));
    $("#selection-errors").hidden = false;
    $("#selection-errors").open = true;
  }
  const remaining = targets.length - tried;
  notice(`Đã ${action.toLowerCase()} ${done}/${targets.length} offer${remaining ? ` · ${remaining} chưa gửi` : ""}.`, errors.length > 0);
}

function selectOptions(select, options, value, placeholder = "Chọn…") {
  const entries = [new Option(placeholder, ""), ...options.map(({id, name}) => new Option(name, id))];
  if (value && !options.some((entry) => entry.id === value)) entries.push(new Option(value, value));
  select.replaceChildren(...entries);
  select.value = value;
}

function fillItemChoices(itemId, fields = [$("#item-type"), $("#item-rarity"), $("#item-name")]) {
  const item = offerCatalog.items.find((row) => row.id === itemId);
  const [type, rarity, names] = fields;
  const labels = (list) => [...new Set(list.filter(Boolean))].map((name) => ({id:name, name}));
  const selectedType = item?.path[0] || type.value;
  const selectedRarity = item?.path[1] || rarity.value;
  const categories = offerCatalog.items.filter((row) => row.path[0] === selectedType);
  const matches = categories.filter((row) => (row.path[1] || "") === selectedRarity);
  selectOptions(type, labels(offerCatalog.items.map((row) => row.path[0])), selectedType);
  selectOptions(rarity, labels(categories.map((row) => row.path[1])), selectedRarity);
  if (rarity === newFields.rarity) rarity.required = categories.some((row) => row.path[1]);
  selectOptions(names, matches.map((row) => ({id:row.id, name:row.path.at(-1)})), itemId || "");
}

const newOfferForm = $("#new-offer-form");
const newFields = newOfferForm.elements;
const newItemFields = ["type", "rarity", "item"].map((name) => newFields.namedItem(name));
let newOfferCatalogReady = false;
let loadingNewCatalog = false;

async function loadNewOfferCatalog() {
  if (newOfferCatalogReady || loadingNewCatalog) return;
  loadingNewCatalog = true;
  const status = $("#new-offer-status");
  status.textContent = "Đang tải danh mục…";
  try {
    offerCatalog ||= await api("/api/offer-catalog");
    fillItemChoices("", newItemFields);
    selectOptions(newFields.mutation, offerCatalog.mutation, "none");
    selectOptions(newFields.range, offerCatalog.incomeRange, "");
    selectOptions(newFields.delivery, Object.entries(offerCatalog.delivery).map(([id,name]) => ({id,name})), "Minute20");
    $("#new-offer-fields").disabled = false;
    newOfferCatalogReady = true;
    status.textContent = "";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    loadingNewCatalog = false;
  }
}

function makeOfferDraft() {
  const item = offerCatalog.items.find((entry) => entry.id === newItemFields[2].value);
  const range = offerCatalog.incomeRange.find((entry) => entry.id === newFields.range.value);
  const mutation = offerCatalog.mutation.find((entry) => entry.id === newFields.mutation.value);
  if (!item || !range || !mutation) throw new Error("Chọn vật phẩm, khoảng M/s và Mutation.");
  const value = newFields.income.valueAsNumber;
  const bounds = range.name.match(/^([\d.]+)(?:-([\d.]+)|\+) ([KMB]\/s)$/);
  const unit = bounds?.[3] || "";
  const factor = {"K/s":1000, "M/s":1e6, "B/s":1e9}[unit] || 1;
  const income = Math.round(value * factor);
  const valid = range.name === "0" ? value === 0 :
    bounds && value >= Number(bounds[1]) && (!bounds[2] || value <= Number(bounds[2]));
  if (!valid || income > offerCatalog.incomeMax) throw new Error("Giá trị M/s phải nằm trong khoảng đã chọn.");
  const file = newFields.photo.files[0];
  if (!file?.size || file.size > 10 * 1024 * 1024 || !/\.(?:jpe?g|png|heic)$/i.test(file.name)) {
    throw new Error("Chọn ảnh JPEG, PNG hoặc HEIC có dung lượng tối đa 10 MB.");
  }
  const title = newFields.title.value.trim() ||
    `${item.path.at(-1)} ${mutation.id === "none" ? "" : mutation.name + " "}${value}${unit}`.slice(0,160);
  const payload = {
    augmentedGame:{gameId:"259", category:"CustomItem", tradeEnvironmentId:item.id, offerAttributes:[
      {id:"steal-a-brainrot-ms",type:"Select",values:[range.id]},
      {id:"steal-a-brainrot-mutations",type:"Select",values:[mutation.id]},
      {id:"steal-a-brainrot-ms-numeric",type:"Numeric",value:income},
    ]},
    details:{offerTitle:title,description:newFields.description.value,guaranteedDeliveryTime:newFields.delivery.value,
      pricing:{quantity:newFields.quantity.valueAsNumber,minQuantity:1,
        pricePerUnit:{amount:newFields.price.valueAsNumber,currency:"USD"}}},
  };
  const sku = `sab-${crypto.randomUUID()}`;
  const csv = `sku,payload_json\r\n${sku},"${JSON.stringify(payload).replaceAll('"','""')}"\r\n`;
  return {sku, csv, file};
}

for (const mode of document.querySelectorAll("[data-listing-mode]")) {
  mode.addEventListener("click", () => {
    const single = mode.dataset.listingMode === "single";
    for (const button of document.querySelectorAll("[data-listing-mode]")) button.setAttribute("aria-pressed", button === mode);
    $("#listing-single").hidden = !single;
    $("#listing-csv").hidden = single;
    if (single) void loadNewOfferCatalog();
  });
}
document.addEventListener("seller-view", ({detail}) => {
  if (detail === "batch" && !$("#listing-single").hidden) void loadNewOfferCatalog();
});
newFields.type.addEventListener("change", () => {
  newFields.rarity.value = "";
  fillItemChoices("", newItemFields);
});
newFields.rarity.addEventListener("change", () => fillItemChoices("", newItemFields));
newFields.range.addEventListener("change", () => {
  const unit = newFields.range.selectedOptions[0]?.text.match(/[KMB]\/s$/)?.[0];
  $("#new-income-unit").textContent = unit ? `(${unit})` : "";
});
newFields.photo.addEventListener("change", () => {
  $("#new-photo-name").textContent = newFields.photo.files[0]?.name || "JPEG, PNG hoặc HEIC · tối đa 10 MB";
});
newOfferForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (running || uploadingPhotos) return notice("Đợi thao tác đang chạy hoàn tất.");
  const submit = newOfferForm.querySelector("button[type=submit]");
  submit.disabled = true;
  try {
    const {sku,csv,file} = makeOfferDraft();
    const rows = await api("/api/preview", {csv});
    clearPhotos();
    events.clear();
    selectedPhotos.set(sku,file);
    staged = rows;
    csvText = csv;
    renderPreview();
    $("#preview").scrollIntoView({block:"nearest"});
  } catch (error) {
    notice(error.message,true);
  } finally {
    submit.disabled = false;
  }
});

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
  if (loadingInventory || changingSelection || changingState.size) return;
  if (!connected) {
    renderInventory();
    return;
  }
  loadingInventory = true;
  $("#refresh").disabled = true;
  renderInventory();
  try {
    inventory = await api("/api/inventory");
    notice(`Đã tải ${inventory.length} offer từ Eldorado.`);
  } finally {
    loadingInventory = false;
    $("#refresh").disabled = false;
    renderInventory();
  }
}

function renderPreview() {
  $("#preview").hidden = !staged.length;
  $("#preview-title").textContent = `Xem trước ${staged.length} offer`;
  updatePublishButton();
  const table = $("#preview-rows");
  table.replaceChildren();
  for (const offer of staged) {
    const row = table.insertRow();
    const event = events.get(offer.sku);
    cell(row, offer.sku);
    cell(row, offer.title);
    cell(row, currency.format(offer.price));
    cell(row, number.format(offer.quantity));
    photoCell(row, offer);
    const ready = (offer.photoReady || uploadedPhotos.has(offer.sku)) && !selectedPhotos.has(offer.sku);
    const result = cell(row, event ? results[event.status] : ready ? "Sẵn sàng" : "Chờ ảnh");
    if (event?.detail) {
      const detail = document.createElement("small");
      detail.className = "publish-detail";
      detail.textContent = event.detail;
      result.append(detail);
    }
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
  const previous = document.querySelector("[data-view][aria-current]")?.dataset.view;
  document.querySelectorAll("[data-view]").forEach((other) => other.removeAttribute("aria-current"));
  tab.setAttribute("aria-current", "page");
  const panel = tab.dataset.panel || tab.dataset.view;
  for (const id of ["overview", "inventory", "batch", "sales", "finance", "messages", "templates", "settings"]) $(`#${id}`).hidden = id !== panel;
  if (panel === "sales") {
    const history = tab.dataset.view === "history";
    if (history || previous === "history") $("#sales-filter").elements.group.value = history ? "Historical" : "Regular";
    $("#sales h1").textContent = history ? "Lịch sử đơn hàng" : "Đơn hàng bán";
  }
  notice("");
  document.dispatchEvent(new CustomEvent("seller-view", {detail:panel}));
}));
$("#settings-connect").addEventListener("click", () => {
  if (!pagesMode && !$("#connect").disabled) $("#connect").click();
});
const templateKey = "eldorado-message-template";
try { $("#message-template").value = localStorage.getItem(templateKey) || ""; } catch {}
$("#save-template").addEventListener("click", () => {
  try {
    localStorage.setItem(templateKey, $("#message-template").value);
    notice("Đã lưu mẫu trên trình duyệt.");
  } catch {
    notice("Trình duyệt chưa cho phép lưu mẫu.", true);
  }
});
$("#copy-template").addEventListener("click", async () => {
  const input = $("#message-template");
  if (!input.value.trim()) return notice("Nhập nội dung mẫu trước.", true);
  try {
    await navigator.clipboard.writeText(input.value);
    notice("Đã sao chép mẫu tin nhắn.");
  } catch {
    input.select();
    notice("Nội dung đã được chọn. Bấm Ctrl+C để sao chép.");
  }
});
document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click",
  () => $(`#${button.dataset.close}`).close()));
$("#search").addEventListener("input", renderInventory);
$("#filter").addEventListener("change", renderInventory);
$("#select-visible").addEventListener("change", (event) => {
  for (const offer of matchingOffers().filter(canSelect)) {
    if (event.target.checked) selectedOffers.add(offer.id);
    else selectedOffers.delete(offer.id);
  }
  for (const checkbox of document.querySelectorAll(".offer-checkbox")) {
    checkbox.checked = selectedOffers.has(checkbox.dataset.offerId);
  }
  updateSelection();
});
$("#clear-selection").addEventListener("click", () => {
  selectedOffers.clear();
  for (const checkbox of document.querySelectorAll(".offer-checkbox")) checkbox.checked = false;
  updateSelection();
});
$("#pause-selected").addEventListener("click", () => changeSelectedOffers("Paused"));
$("#resume-selected").addEventListener("click", () => changeSelectedOffers("Active"));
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
    clearPhotos();
    form.reset();
    $("#credentials").close();
    inventory = [];
    setConnected(true);
    renderPreview();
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
  if (!running && !uploadingPhotos) {
    clearPhotos();
    staged = [];
    renderPreview();
  }
});
$("#preview-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (running || uploadingPhotos) return notice("Đợi thao tác đang chạy hoàn tất.");
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    const file = $("#file").files[0];
    if (file.size > 10_000_000) throw new Error("File CSV phải nhỏ hơn 10 MB.");
    const content = await file.text();
    staged = await api("/api/preview", {csv:content});
    csvText = content;
    clearPhotos();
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
$("#upload-photos").addEventListener("click", uploadSelectedPhotos);
$("#publish").addEventListener("click", async () => {
  if (!window.confirm(`Đăng ${staged.length} offer vào cửa hàng Eldorado?`)) return;
  $("#publish").disabled = true;
  try {
    await api("/api/publish", {csv:csvText, photos:Object.fromEntries(uploadedPhotos)});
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

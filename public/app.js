"use strict";
const $ = (s) => document.querySelector(s);
const form = $("#search");
const MAX_DAYS = 31;
const PARALLEL = 4;

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const rupees = (n) => "₹" + n.toLocaleString("en-IN");
const fmtDay = (s, opts = { weekday: "short", day: "numeric", month: "short" }) => fromIso(s).toLocaleDateString("en-IN", opts);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---- defaults --------------------------------------------------------------
const today = new Date();
$("#start").value = iso(addDays(today, 1));
$("#end").value = iso(addDays(today, 14));
$("#start").min = $("#end").min = iso(today);
$("#swap").addEventListener("click", () => { const f = $("#from").value; $("#from").value = $("#to").value; $("#to").value = f; });

// ---- city suggestions (AbhiBus's own city list) ------------------------------
function citySuggest(input) {
  const list = document.getElementById(input.getAttribute("aria-controls"));
  let items = [];
  let active = -1;
  let timer;
  let ctrl;

  const close = () => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  };
  const highlight = (i) => {
    active = i;
    [...list.children].forEach((li, j) => li.setAttribute("aria-selected", String(j === i)));
    if (i >= 0 && list.children[i]) {
      input.setAttribute("aria-activedescendant", list.children[i].id);
      list.children[i].scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const choose = (i) => {
    if (!items[i]) return;
    input.value = items[i].name;
    close();
  };
  const show = (cities, q) => {
    items = cities;
    list.innerHTML = cities.length
      ? cities.map((c, i) => `<li role="option" id="${list.id}-${i}" aria-selected="false" data-i="${i}">${esc(c.name)}<small>${esc(c.state)}</small></li>`).join("")
      : `<li class="empty" role="option" aria-disabled="true">AbhiBus has no city matching “${esc(q)}”</li>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    highlight(cities.length ? 0 : -1);
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) return close();
    timer = setTimeout(async () => {
      ctrl?.abort();
      ctrl = new AbortController();
      try {
        const res = await fetch("/api/cities?q=" + encodeURIComponent(q), { signal: ctrl.signal });
        if (!res.ok) return close();
        if (input.value.trim() === q && document.activeElement === input) show(await res.json(), q);
      } catch { /* aborted or offline: leave the typed text as it is */ }
    }, 150);
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(Math.min(active + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight(Math.max(active - 1, 0)); }
    else if (e.key === "Enter" && active >= 0) { e.preventDefault(); choose(active); }
    else if (e.key === "Escape") close();
    else if (e.key === "Tab" && active >= 0) choose(active);
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li[data-i]");
    if (li) { e.preventDefault(); choose(Number(li.dataset.i)); }
  });
  input.addEventListener("blur", () => setTimeout(close, 100));
  input.addEventListener("focus", () => input.select());
}
citySuggest($("#from"));
citySuggest($("#to"));

let state = { days: [], selected: null, view: "chart", run: null };

// A shared link (?from=…&to=…&start=…&end=…) fills the form and runs the search.
const initial = new URLSearchParams(location.search);
if (initial.get("from") && initial.get("to")) {
  for (const [k, v] of initial) if (form.elements[k]) form.elements[k].value = v;
  queueMicrotask(() => form.requestSubmit());
}

// ---- search ----------------------------------------------------------------
form.addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(form);
  const start = fromIso(fd.get("start"));
  const end = fromIso(fd.get("end"));
  const count = Math.round((end - start) / 864e5) + 1;
  if (count < 1) return setStatus("The last day has to be on or after the first day.", true);
  if (count > MAX_DAYS) return setStatus(`Pick ${MAX_DAYS} days or fewer. You picked ${count}.`, true);
  if (fd.get("start") < iso(today)) return setStatus("The first day can't be in the past.", true);

  const params = new URLSearchParams();
  for (const [k, v] of fd) if (v && !["start", "end"].includes(k)) params.set(k, String(v).trim());
  // Keep the search in the address bar so it can be bookmarked or shared.
  const share = new URLSearchParams(params);
  share.set("start", fd.get("start"));
  share.set("end", fd.get("end"));
  history.replaceState(null, "", "?" + share);

  state.run?.abort();
  const run = new AbortController();
  state = { ...state, run, params: params.toString(), selected: null, query: { from: fd.get("from").trim(), to: fd.get("to").trim() } };
  state.days = Array.from({ length: count }, (_, i) => ({ date: iso(addDays(start, i)), status: "loading" }));
  $("#results").hidden = false;
  $("#day").hidden = true;
  setStatus("");
  render();

  const todo = [...state.days];
  const worker = async () => {
    while (todo.length && !run.signal.aborted) {
      const day = todo.shift();
      const p = new URLSearchParams(params);
      p.set("date", day.date);
      try {
        const res = await fetch("/api/day?" + p, { signal: run.signal });
        const data = await res.json();
        Object.assign(day, res.ok ? data : { status: "error", message: data.error || "Search failed." });
      } catch (err) {
        if (run.signal.aborted) return;
        Object.assign(day, { status: "error", message: "Couldn't reach BusFinder's server." });
      }
      if (!run.signal.aborted) render();
    }
  };
  Promise.all(Array.from({ length: PARALLEL }, worker)).then(() => {
    if (run.signal.aborted) return;
    const firstBest = bestDay();
    if (firstBest && state.selected == null) select(firstBest.date);
    const errs = state.days.filter((d) => d.status === "error");
    if (errs.length === state.days.length) setStatus(errs[0].message, true);
  });
});

function setStatus(msg, isError = false) {
  const el = $("#status");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.hidden = !msg;
}

const okDays = () => state.days.filter((d) => d.status === "ok");
function bestDay() {
  const ok = okDays();
  return ok.length ? ok.reduce((a, b) => (b.minFare < a.minFare ? b : a)) : null;
}

// ---- render ----------------------------------------------------------------
function niceMax(v) {
  if (v <= 0) return 100;
  const step = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * step >= v * 1.08) return m * step;
  return 10 * step;
}

function render() {
  renderHeadline();
  renderChart();
  renderTable();
}

function renderHeadline() {
  const done = state.days.filter((d) => d.status !== "loading").length;
  const total = state.days.length;
  const best = bestDay();
  const ok = okDays();
  const h = $("#headline");
  if (done < total) {
    h.textContent = `Checking ${total} days… ${done} done`;
    return;
  }
  if (!best) {
    h.textContent = state.days.some((d) => d.status === "none") ? "No buses match on any of these days. Try removing a filter." : "Couldn't get fares for these days.";
    return;
  }
  const worst = ok.reduce((a, b) => (b.minFare > a.minFare ? b : a));
  const saving = worst.minFare - best.minFare;
  const ties = ok.filter((d) => d.minFare === best.minFare).length;
  let text = `Cheapest day is ${fmtDay(best.date, { weekday: "long", day: "numeric", month: "short" })} at ${rupees(best.minFare)}`;
  if (ties > 1) text = `Cheapest fare is ${rupees(best.minFare)}, on ${ties} days`;
  if (saving > 0) text += `, ${rupees(saving)} less than the priciest day`;
  const q = state.query;
  if (best.from && (best.from.toLowerCase() !== q.from.toLowerCase() || best.to.toLowerCase() !== q.to.toLowerCase())) {
    text += `. AbhiBus searched ${best.from} → ${best.to}`;
  }
  h.textContent = text + ".";
}

function renderChart() {
  const ok = okDays();
  const max = niceMax(Math.max(0, ...ok.map((d) => d.minFare)));
  const best = bestDay();

  const grid = $("#grid");
  grid.innerHTML = "";
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    const t = document.createElement("div");
    t.className = "tick" + (i === 0 ? " zero" : "");
    t.style.bottom = (i / 4) * 100 + "%";
    t.innerHTML = `<span>${rupees(Math.round(v))}</span>`;
    grid.appendChild(t);
  }

  const cols = $("#cols");
  cols.innerHTML = "";
  // Label every day only when each column has room for "16 / Sat".
  const colWidth = cols.clientWidth / state.days.length;
  const every = colWidth >= 34 ? 1 : colWidth >= 18 ? 2 : 3;
  state.days.forEach((d, i) => {
    const date = fromIso(d.date);
    const b = document.createElement("button");
    b.type = "button";
    const isBest = best && d.status === "ok" && d.minFare === best.minFare;
    b.className = `col ${d.status}` + (isBest ? " best" : "") + (state.selected === d.date ? " selected" : "") + ([0, 6].includes(date.getDay()) ? " weekend" : "");
    b.disabled = d.status !== "ok";
    const pct = d.status === "ok" ? (d.minFare / max) * 100 : d.status === "loading" ? 35 : 0;
    const label = d.status === "ok" ? `${fmtDay(d.date)}: cheapest ${rupees(d.minFare)}, ${d.total} buses${isBest ? ", cheapest day" : ""}`
      : d.status === "loading" ? `${fmtDay(d.date)}: loading` : `${fmtDay(d.date)}: ${d.message}`;
    b.setAttribute("aria-label", label);
    b.setAttribute("aria-pressed", String(state.selected === d.date));
    const showDate = i % every === 0;
    b.innerHTML = `
      <span class="bar-area" style="--h:${pct}%">
        <span class="bar" style="height:${pct}%"></span>
        ${isBest && (colWidth >= 40 || d.date === best.date) ? `<span class="flag">${rupees(d.minFare)}</span>` : ""}
      </span>
      <span class="xlab">${showDate ? `<b>${date.getDate()}</b>${date.toLocaleDateString("en-IN", { weekday: "short" })}` : ""}</span>`;
    b.addEventListener("click", () => select(d.date));
    b.addEventListener("pointerenter", () => showTip(b, d, isBest));
    b.addEventListener("focus", () => showTip(b, d, isBest));
    b.addEventListener("pointerleave", hideTip);
    b.addEventListener("blur", hideTip);
    cols.appendChild(b);
  });
}

function showTip(el, d, isBest) {
  const tip = $("#tooltip");
  const chart = $("#chart").getBoundingClientRect();
  const r = el.getBoundingClientRect();
  let body;
  if (d.status === "ok") {
    const b = d.buses[0];
    body = `<strong>${rupees(d.minFare)}</strong>${isBest ? " · cheapest day" : ""}<br>${esc(fmtDay(d.date, { weekday: "long", day: "numeric", month: "short" }))}<br>${esc(b.operator)}, leaves ${esc(b.dep)}<br>${d.total} buses on this day`;
  } else if (d.status === "loading") body = `${esc(fmtDay(d.date))}<br>Checking fares…`;
  else body = `${esc(fmtDay(d.date))}<br>${esc(d.message)}`;
  tip.innerHTML = body;
  tip.hidden = false;
  const bar = el.querySelector(".bar").getBoundingClientRect();
  const x = Math.min(Math.max(r.left + r.width / 2 - chart.left, 90), chart.width - 90);
  tip.style.left = x + "px";
  tip.style.top = Math.min(bar.top, r.bottom - 60) - chart.top + "px";
}
function hideTip() { $("#tooltip").hidden = true; }

function renderTable() {
  const best = bestDay();
  const tbody = $("#table tbody");
  tbody.innerHTML = state.days.map((d) => {
    const isBest = best && d.status === "ok" && d.minFare === best.minFare;
    const fare = d.status === "ok" ? rupees(d.minFare) + (isBest ? " (cheapest)" : "") : d.status === "loading" ? "…" : "—";
    const n = d.status === "ok" || d.status === "none" ? d.total ?? "—" : "—";
    const op = d.status === "ok" ? esc(d.buses[0].operator) : d.status === "loading" ? "" : esc(d.message);
    return `<tr class="${isBest ? "best" : ""}" data-date="${d.date}" tabindex="${d.status === "ok" ? 0 : -1}"><td>${esc(fmtDay(d.date))}</td><td>${fare}</td><td>${n}</td><td>${op}</td></tr>`;
  }).join("");
}
$("#table tbody").addEventListener("click", (e) => { const tr = e.target.closest("tr"); if (tr) select(tr.dataset.date); });
$("#table tbody").addEventListener("keydown", (e) => { if (e.key === "Enter") { const tr = e.target.closest("tr"); if (tr) select(tr.dataset.date); } });

document.querySelectorAll(".view-toggle button").forEach((btn) =>
  btn.addEventListener("click", () => {
    state.view = btn.dataset.view;
    document.querySelectorAll(".view-toggle button").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    $("#chart").hidden = state.view !== "chart";
    $("#table").hidden = state.view !== "table";
  })
);

// ---- selected day ----------------------------------------------------------
function select(date) {
  const d = state.days.find((x) => x.date === date);
  if (!d || d.status !== "ok") return;
  state.selected = date;
  renderChart();
  $("#day").hidden = false;
  $("#day-title").textContent = `Buses on ${fmtDay(date, { weekday: "long", day: "numeric", month: "long" })}, cheapest first`;
  const book = $("#day-book");
  book.hidden = !d.bookingUrl;
  if (d.bookingUrl) book.href = d.bookingUrl;
  renderBuses(d);
}

function busRow(d, b) {
  return `
    <li class="bus">
      <div class="when"><b>${esc(b.dep)}</b> → ${esc(b.arr)}<small>${esc(b.duration || "")}</small></div>
      <div class="what"><b>${esc(b.operator)}</b><small>${esc([b.type, b.rating ? `★ ${b.rating}${b.ratings ? ` (${b.ratings.toLocaleString("en-IN")})` : ""}` : null, b.seats != null ? `${b.seats} seats left` : null].filter(Boolean).join(" · "))}</small></div>
      <div class="fare"><b>${rupees(b.fare)}</b>${b.was ? `<s>${rupees(b.was)}</s>` : ""}</div>
      ${b.bookUrl || d.bookingUrl ? `<a class="book-bus" href="${esc(b.bookUrl || d.bookingUrl)}" target="_blank" rel="noopener"
         aria-label="Book ${esc(b.operator)} leaving ${esc(b.dep)} on AbhiBus">Book</a>` : ""}
    </li>`;
}

function renderBuses(d) {
  $("#day-list").innerHTML = d.buses.map((b) => busRow(d, b)).join("");
  const more = $("#day-more");
  more.hidden = !d.hasMore;
  more.disabled = d.loadingMore === true;
  more.textContent = d.loadingMore === true ? "Loading…" : "Show 10 more buses";
  const shown = d.buses.length;
  $("#day-count").textContent = d.moreError ? d.moreError
    : `Showing ${shown} of ${d.total} bus${d.total === 1 ? "" : "es"}`;
}

// AbhiBus pages its results: 5 on page 1, then 10 per page.
$("#day-more").addEventListener("click", async () => {
  const d = state.days.find((x) => x.date === state.selected);
  if (!d || d.loadingMore === true) return;
  const run = state.run;
  d.loadingMore = true;
  d.moreError = null;
  renderBuses(d);
  const p = new URLSearchParams(state.params);
  p.set("date", d.date);
  p.set("page", String((d.page || 1) + 1));
  try {
    const res = await fetch("/api/day?" + p);
    const data = await res.json();
    if (run !== state.run) return; // a new search started meanwhile
    if (!res.ok || data.status === "error") throw new Error(data.error || data.message || "Couldn't load more buses.");
    const known = new Set(d.buses.map((b) => b.busRef));
    d.buses.push(...(data.buses || []).filter((b) => !known.has(b.busRef)));
    d.page = (d.page || 1) + 1;
    d.hasMore = !!data.hasMore;
    d.loadingMore = false;
  } catch (err) {
    d.loadingMore = false;
    d.moreError = `${err.message} Try again.`;
  }
  if (state.selected === d.date) {
    const first = $("#day-list").children.length;
    renderBuses(d);
    // Move keyboard focus to the first new bus so the list can be read on from there.
    $("#day-list").children[first]?.querySelector("a")?.focus({ preventScroll: false });
  }
});

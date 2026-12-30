const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseSearch } = require("../parse");

const fx = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name + ".md"), "utf8");

test("parses a normal price-sorted search", () => {
  const r = parseSearch(fx("ok"), "2027-01-05");
  assert.equal(r.status, "ok");
  assert.equal(r.from, "Hyderabad");
  assert.equal(r.to, "Vijayawada");
  assert.ok(r.total > 5);
  assert.equal(r.buses.length, 5);
  assert.equal(r.minFare, r.buses[0].fare);
  const b = r.buses[0];
  assert.ok(b.operator && !b.operator.includes("*"));
  assert.match(b.dep, /^\d{1,2}:\d{2} [AP]M$/);
  assert.ok(Number.isInteger(b.seats));
  assert.match(b.busRef, /^\d+\/Hyderabad\/\d+\/Vijayawada\/2027-01-05\/\d+$/);
  assert.match(r.bookingUrl, /^https:\/\/www\.abhibus\.com\/bus_search\/Hyderabad\/\d+\/Vijayawada\/\d+\/05-01-2027\/O$/);
  for (let i = 1; i < r.buses.length; i++) assert.ok(r.buses[i].fare >= r.buses[i - 1].fare, "sorted by price");
});

test("each bus links to its own seat layout page on AbhiBus", () => {
  const r = parseSearch(fx("ok"), "2027-01-05");
  for (const b of r.buses) {
    const serviceId = b.busRef.split("/").pop();
    assert.equal(b.bookUrl, `https://www.abhibus.com/seat-layout-web/?serviceKey=${serviceId}`);
  }
});

test("parses a later page of results", () => {
  const r = parseSearch(fx("page2"), "2027-01-08");
  assert.equal(r.status, "ok");
  assert.equal(r.buses.length, 10);
  assert.equal(r.buses[0].n, 6);
  assert.ok(r.total > 100, "total comes from the header even without a 'from ₹' summary");
  assert.equal(r.hasMore, true);
  assert.ok(r.buses.every((b) => b.bookUrl));
});

test("page 1 says whether more buses exist", () => {
  assert.equal(parseSearch(fx("ok"), "2027-01-05").hasMore, true);
});

test("a page past the end reports the end, not an error", () => {
  const r = parseSearch(fx("lastpage"), "2027-01-06");
  assert.equal(r.status, "end");
  assert.equal(r.hasMore, false);
});

test("parses government (RTC) results", () => {
  const r = parseSearch(fx("rtc"), "2027-01-05");
  assert.equal(r.status, "ok");
  assert.ok(r.buses.every((b) => b.operator && b.fare > 0));
});

test("parses fares with thousands separators", () => {
  const r = parseSearch(fx("long"), "2027-01-06");
  assert.equal(r.status, "ok");
  assert.ok(r.minFare >= 1000);
  assert.equal(r.minFare, r.buses[0].fare);
});

test("keeps bracketed extras together", () => {
  const { parseFact } = require("../parse");
  const b = parseFact("1. X Travels, AC Sleeper (2 + 1) | 5:45 AM to 11:45 AM (6h 0m) | Rs 449 (was Rs 499) | 34 seats left | rating 2.1 from 364 | 2 Yr Old Bus, 10 Single Berths (LB-4, UB-6), 1 woman already booked");
  assert.deepEqual(b.extras, ["2 Yr Old Bus", "10 Single Berths (LB-4, UB-6)", "1 woman already booked"]);
  assert.equal(b.was, 499);
});

test("cheapest fare comes from the listed buses, not the summary line", () => {
  // AbhiBus's "from ₹436" summary ignored the rating filter; the cheapest listed bus was ₹719.
  const r = parseSearch(fx("rated"), "2027-01-08");
  assert.equal(r.status, "ok");
  assert.equal(r.minFare, Math.min(...r.buses.map((b) => b.fare)));
  assert.ok(r.buses.every((b) => b.rating >= 4.5));
});

test("reports no matching buses", () => {
  const r = parseSearch(fx("nomatch"), "2027-01-05");
  assert.equal(r.status, "none");
  assert.ok(r.total > 0);
});

test("reports an unknown city", () => {
  const r = parseSearch(fx("nocity"), "2027-01-06");
  assert.equal(r.status, "error");
  assert.match(r.message, /Zzqx/);
});

test("unreadable text is an error, not a guess", () => {
  const r = parseSearch("Something changed completely.", "2027-01-06");
  assert.equal(r.status, "error");
});

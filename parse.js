// Turns the markdown that AbhiBus's search_buses tool returns into data.
// The tool is written for chat assistants, so this is text parsing: keep it
// tolerant, and fail loudly (status "error") rather than invent numbers.

const num = (s) => (s == null ? null : Number(String(s).replace(/,/g, "")));

function bookingUrl(ref, date) {
  // busRef: fromId/From/toId/To/YYYY-MM-DD/serviceId
  const [fromId, from, toId, to] = ref.split("/");
  const [y, m, d] = date.split("-");
  const seg = (s) => encodeURIComponent(s);
  return `https://www.abhibus.com/bus_search/${seg(from)}/${fromId}/${seg(to)}/${toId}/${d}-${m}-${y}/O`;
}

// One bus's seat layout page: the link AbhiBus's own "share this bus" button
// builds. The serviceKey is the service id at the end of the busRef, which is
// specific to that bus on that date.
function seatLayoutUrl(ref) {
  const serviceId = ref.split("/").pop();
  if (!/^\d+$/.test(serviceId)) return null;
  return `https://www.abhibus.com/seat-layout-web/?serviceKey=${serviceId}`;
}

function parseFact(line) {
  // "1. Ziel Mobility, AC Seater (2 + 2) | 9:45 PM to 5:20 AM (7h 35m) | Rs 314 (was Rs 349) | 33 seats left | rating 4.3 from 252 | Electric, 1 Yr Old Bus"
  const m = line.match(/^(\d+)\.\s+(.*)$/);
  if (!m) return null;
  const parts = m[2].split(" | ");
  const bus = { n: Number(m[1]), operator: null, type: null, dep: null, arr: null, duration: null, fare: null, was: null, seats: null, rating: null, ratings: null, extras: [] };
  const head = parts.shift() || "";
  const comma = head.indexOf(", ");
  bus.operator = comma > 0 ? head.slice(0, comma) : head;
  bus.type = comma > 0 ? head.slice(comma + 2) : null;
  for (const p of parts) {
    let x;
    if ((x = p.match(/^(\d{1,2}:\d{2}\s*[AP]M) to (\d{1,2}:\d{2}\s*[AP]M)(?:\s*\(([^)]+)\))?/i))) {
      [bus.dep, bus.arr, bus.duration] = [x[1], x[2], x[3] || null];
    } else if ((x = p.match(/^Rs\s*([\d,]+)(?:\s*\(was Rs\s*([\d,]+)\))?/))) {
      [bus.fare, bus.was] = [num(x[1]), num(x[2])];
    } else if ((x = p.match(/^(\d+) seats? left/))) {
      bus.seats = Number(x[1]);
    } else if ((x = p.match(/^rating ([\d.]+)(?: from ([\d,]+))?/))) {
      [bus.rating, bus.ratings] = [Number(x[1]), num(x[2])];
    } else if (p.trim()) {
      // split on commas that aren't inside brackets: "10 Single Berths (LB-4, UB-6)"
      bus.extras.push(...p.split(/,\s*(?![^()]*\))/).map((s) => s.trim()).filter(Boolean));
    }
  }
  return bus;
}

function parseSearch(text, date) {
  const base = { date };
  const notFound = text.match(/I could not find a city called "([^"]+)"/);
  if (notFound) return { ...base, status: "error", message: `AbhiBus doesn't know a city called "${notFound[1]}".` };
  if (/^That is all \d+ buses/m.test(text)) {
    return { ...base, status: "end", hasMore: false, buses: [], message: "No more buses on this day." };
  }
  if (/^No buses match/m.test(text)) {
    const total = text.match(/(\d[\d,]*) buses run on this route/);
    return { ...base, status: "none", total: total ? num(total[1]) : 0, message: "No buses match these filters." };
  }

  const heading = text.match(/^###\s*(.+?)\s*→\s*(.+?)\s*$/m);
  // Page 1: "554 buses (sorted by price) · from **₹314**"; later pages: "554 buses (...) · showing 6 to 15"
  const totalMatch = text.match(/·\s*(\d[\d,]*) buses?\b/);
  const summary = text.match(/from \*\*₹([\d,]+)\*\*/);
  const factsAt = text.indexOf("FACTS");
  const facts = factsAt < 0 ? [] : text.slice(factsAt).split("\n").map(parseFact).filter(Boolean);
  const refs = [...text.matchAll(/option (\d+) busRef: (\S+)/g)].reduce((o, r) => ((o[r[1]] = r[2]), o), {});

  // Operator names are cleaner in the table ("**Name** · type"): prefer them.
  for (const row of text.matchAll(/^\|\s*(\d+)\s*\|[^|]*\|\s*\*\*(.+?)\*\*\s*·\s*([^|]+?)(?:\s*·\s*★[^|]*)?\|/gm)) {
    const bus = facts.find((b) => b.n === Number(row[1]));
    if (bus) [bus.operator, bus.type] = [row[2].trim(), row[3].trim()];
  }

  if (!heading || !facts.length || facts.some((b) => b.fare == null)) {
    if (/no buses/i.test(text)) return { ...base, status: "none", total: 0, message: "No buses on this date." };
    return { ...base, status: "error", message: "AbhiBus replied in a format BusFinder can't read.", raw: text.slice(0, 400) };
  }

  for (const b of facts) {
    b.busRef = refs[b.n] || null;
    b.bookUrl = b.busRef ? seatLayoutUrl(b.busRef) : null;
  }
  const ref = facts.find((b) => b.busRef)?.busRef;
  return {
    ...base,
    status: "ok",
    from: heading[1],
    to: heading[2],
    total: totalMatch ? num(totalMatch[1]) : facts.length,
    // The summary's "from ₹X" can ignore some filters (seen with minRating), so the
    // day's cheapest fare is the cheapest bus actually listed, which you can book.
    minFare: Math.min(...facts.map((b) => b.fare)),
    summaryFrom: summary ? num(summary[1]) : null,
    hasMore: /say "more" for the next/.test(text),
    buses: facts,
    bookingUrl: ref ? bookingUrl(ref, date) : null,
  };
}

module.exports = { parseSearch, parseFact, bookingUrl };

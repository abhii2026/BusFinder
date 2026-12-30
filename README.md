# BusFinder

Find the cheapest day to take a bus between two Indian cities. Pick a route and
up to 31 days; BusFinder asks AbhiBus for each day's fares and charts the
cheapest fare per day. Click a day to see its buses, cheapest first: five at first, then "Show 10 more
buses" to go through the whole list. Each bus links to its own seat page on
abhibus.com.

## Run

```
npm start        # http://localhost:5173  (PORT=xxxx to change)
npm test         # parser tests against saved AbhiBus responses
```

Node 18+ and no dependencies.

Searches can be shared as links: `/?from=Mumbai&to=Goa&start=2027-01-04&end=2027-01-31&seatType=sleeper`

## How it works

- `server.js` serves `public/` and `GET /api/day?from&to&date[&filters][&page]`.
  AbhiBus pages results: 5 on page 1, then 10 per page. Each
  call is one `search_buses` call (sorted by price) to AbhiBus's public MCP
  server at `https://www.abhibus.com/mcp`. At most 4 calls run at once, and
  results are cached for 10 minutes.
- `parse.js` turns the tool's reply into JSON. AbhiBus writes that reply as
  markdown meant for chat assistants, not as structured data, so the parser may
  need updating if AbhiBus changes the wording. If it can't read a reply it
  says so (`status: "error"`) and never guesses. `test/fixtures/` holds real
  replies; refresh them and run `npm test` to check.
- Filters: AC/non-AC, sleeper/seater, government/private, minimum star rating
  and a departure time window (`ac`, `seatType`, `operatorType`, `minRating`,
  `departureAfter`, `departureBefore`; `maxPrice` is API-only). AbhiBus applies
  them itself.
- City suggestions: `GET /api/cities?q=` proxies AbhiBus's own city
  autocompleter (documented for agents in abhibus.com/agents.md), so you only
  pick cities AbhiBus knows. Results are cached for an hour.
- A day's cheapest fare is the cheapest bus AbhiBus actually lists. Its summary
  line ("from ₹X") can ignore some filters, such as rating, so it isn't used.
- AbhiBus may quietly swap a city it doesn't list for a nearby one (for example
  "Navi Mumbai" becomes Mumbai). The headline says which route was searched when
  that happens.
- Each bus has a Book link to its own seat layout page on AbhiBus,
  `https://www.abhibus.com/seat-layout-web/?serviceKey=<serviceId>`. This is
  the link AbhiBus's "share this bus" button builds; the service id is the last
  part of the MCP `busRef` and is specific to that bus and date. "See all buses
  on AbhiBus" opens the whole day's results.

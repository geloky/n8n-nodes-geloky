# Changelog

## 0.5.1

- The node's codex file (`Geloky.node.json`) gives `nodeVersion` 2.0, the version new nodes get since 0.3.0, as n8n's
  review asked. The node itself is unchanged.

## 0.5.0

- US Demographics on Geocode Address and Reverse Geocode: a `demographics` object with the US Census Bureau's American
  Community Survey 2020-2024 figures for the place's block group (the tract where the block group has none): people,
  households, age, income and home value with margins of error, rent, homeowners, education, unemployment and
  poverty, with the API's `demographics=1`. $0.001 more for a place with figures; one outside the US, or found only as
  a city or a ZIP code, gets `area: null` and a `note`, and costs nothing more.

## 0.4.0

- Clean Address, under Geocoding: an address as it was typed, in any country, back in one spelling and split into
  `street`, `unit`, `city`, `state`, `zip` (filled in or corrected), `zip4`, `country` and `country_code`, with
  `clean_address` on one line, its point, a `status` (OK, Check or Not found), `notes` on what changed and
  `duplicate_of` for an address an earlier item of the run already had, however it was typed. With
  `GET /api/geo/geocode?clean=1`: $0.002 an address; an empty one or a placeholder such as n/a costs nothing.
- Look Up ZIP Code (under ZIP Code), Look Up County and Look Up City (two new resources, County and City): a US ZIP
  code's, county's or city's row of Geloky's US databases, with `GET /api/geo/zip-lookup`, `county-lookup` and
  `city-lookup`: the centre point (`lat`, `lng`), state, county and its FIPS code, population and time zone; a ZIP
  code's `zip_area`, `approximate` and `military` flags; a county's full name; a city's type, ZIP codes, Census place
  code and USGS ID; and `data_release`. A county or a city is found by its name and state (a city also by its Census
  place code or USGS ID); a name several states share comes back with its `candidates`. $0.001 when found; an item not
  found costs nothing.

## 0.3.0

- Calculate Route: the road route through 2 to 25 stops in the order given, each an address or a point, with
  `GET /api/geo/route`: every leg and the total, optionally the shape to draw it. One item for the route, or one per
  leg. $0.001 per leg and per different address.
- Find Nearest Location: which of up to 500 locations is nearest to each item's customer, with
  `POST /api/geo/nearest-location`. $0.003 a customer by road, $0.001 in a straight line, and $0.001 per different
  address. Locations given as addresses are looked up on the first item only, then sent as the points found.
- Find ZIP Codes Within Radius: every US ZIP code within up to 100 miles of a ZIP code, an address or a point, with
  `GET /api/geo/zip-radius`. One item for the place, or one per ZIP code. $0.001 a place found and $0.001 an address.
- Extra Columns on Geocode Address and Reverse Geocode: the time zone, and in the US the county, census tract and block
  group, and congressional district, with the API's `fields`. $0.001 more a lookup.
- Node version 2 groups the operations by resource (Geocoding, Distance, ZIP Code), as n8n asks of a node with more
  than five. Nodes already in workflows stay version 1, with the one list of operations, and work as before.

## 0.2.0

- Calculate Distance Matrix: the road distance and travel time from every origin to every destination, or within one
  list, with `POST /api/geo/distance-matrix`. An item for each pair, or one item with the grids.
- The node's icon is the corrected Geloky mark: the beam's tip reaches the dot's centre, as on geloky.com.
- n8n has verified the node (December 2026). The README says how to install it from the nodes panel, on n8n Cloud
  too, and links the guide's section on calling the rest of Geloky's API from an HTTP Request node.

## 0.1.3

- The credential's key check calls Geloky's free REST call `GET /api/geo/balance` instead of its MCP server, as n8n's
  verification requires. It still costs nothing and still passes with an empty wallet.

## 0.1.2

- The README says what to do on n8n Cloud until n8n verifies the node. The node itself is unchanged.
- The first version published through npm trusted publishing, from GitHub Actions with no token.

## 0.1.1

- The node's Docs link and the credential's help link open Geloky's guide to this node:
  https://geloky.com/blog/geocode-addresses-in-n8n

## 0.1.0

- First version: Geocode Address, Reverse Geocode and Calculate Distance, paid from the Geloky API wallet.
- The Geloky API credential is checked with a free call, so an empty wallet can still connect.

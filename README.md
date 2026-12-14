# n8n-nodes-geloky

This is an n8n community node. It lets you use [Geloky](https://geloky.com) in your n8n workflows.

Geloky is a geocoding and distance service. It turns addresses into latitude and longitude, with the time zone,
county and census tract if you like, cleans addresses as people typed them, and turns coordinates into addresses. It
measures road distance and travel time between two places, as a whole distance matrix or along a route through
several stops, finds which of your locations is nearest to each customer, lists the US ZIP codes within a radius,
and looks up a US ZIP code's, county's or city's details. Everything is paid per lookup from a prepaid API wallet.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation
platform.

[Installation](#installation)
[Operations](#operations)
[Credentials](#credentials)
[Compatibility](#compatibility)
[Usage](#usage)
[Resources](#resources)
[Version history](#version-history)

## Installation

n8n has verified this node, so it installs from the nodes panel, on n8n Cloud and on self-hosted n8n. An owner or
admin searches for **Geloky**, opens it under **More from the community** and presses **Install node**, as
[n8n's guide to verified community nodes](https://docs.n8n.io/integrations/community-nodes/installation/verified-install/)
shows. On n8n Cloud, verified community nodes must be turned on in the Admin Panel. On self-hosted n8n, you can also
install the package `n8n-nodes-geloky` by name from **Settings → Community nodes**.

For a Geloky call the node doesn't have, an **HTTP Request** node calls Geloky's REST API with the same key, as
[Geloky's guide shows](https://geloky.com/blog/geocode-addresses-in-n8n#the-rest-of-gelokys-api-the-http-request-node).

## Operations

The operations are grouped by resource: **Geocoding**, **Distance**, **ZIP Code**, **County** and **City**. A Geloky
node added to a workflow before 0.3.0 keeps its one list of operations (node version 1) and works as before.

| Resource | Operation | What you give it | What you get | Cost |
| --- | --- | --- | --- | --- |
| Geocoding | Clean Address | An address as it was typed, in any country | `clean_address`, `street`, `unit`, `city`, `state`, `zip`, `zip4`, `country`, `country_code`, `latitude`, `longitude`, `status`, `notes`, `duplicate_of` | $0.002, found or not; an empty address or a placeholder such as n/a costs nothing |
| Geocoding | Geocode Address | An address, a place or a postal code | `latitude`, `longitude`, `coordinates`, `matched_address`, `map_url` | $0.001, found or not |
| Geocoding | Reverse Geocode | Latitude and longitude, in decimal degrees | `address`, `type` (address, place, street or area), `distance_m`, `address_latitude`, `address_longitude`, `plus_code`, `map_url` | $0.001, found or not |
| Distance | Calculate | From and To: each an address, or a latitude and longitude such as `40.74838,-73.98485` | `distance`, `distance_units`, `travel_time_minutes`, `straight_line`, both ends' coordinates and matched addresses | $0.001, plus $0.001 for each end given as an address |
| Distance | Calculate Distance Matrix | Origins and Destinations: one place per line, or separated by `\|`; leave Destinations empty to measure the origins within one list | An item for each pair: `origin`, `destination`, `distance`, `distance_units`, `travel_time_minutes`, `by_road`, `straight_line_distance`, both places' coordinates and matched addresses. Or one item with the grids | $0.001 per pair by road (in a straight line, per origin), plus $0.001 per address found |
| Distance | Calculate Route | Stops: 2 to 25, in the order to visit them, one per line or separated by `\|`; each an address or a point | `distance`, `travel_time_minutes`, `straight_line`, and `legs`: each leg's `from`, `to`, `distance`, `travel_time_minutes`, both ends' coordinates and the addresses found | $0.001 per leg, plus $0.001 for each different address |
| Distance | Find Nearest Location | Customer: an address or a point. Locations: up to 500, such as stores or warehouses | `nearest_index`, `nearest_name`, its coordinates and address, `distance`, `travel_time_minutes`, `by_road`, `straight_line_distance`, the customer's coordinates and address | $0.003 a customer by road, $0.001 in a straight line, plus $0.001 for each different address |
| ZIP Code | Find ZIP Codes Within Radius | Place: a US ZIP code, an address or a point. Radius: up to 100 miles (160.9 km) | `zip_codes`, nearest first, each with `zip`, `city`, `state`, `distance` and `people`; `count`, `people`, and the place's coordinates | $0.001 a place found, plus $0.001 for an address; a place not found costs nothing |
| ZIP Code | Look Up ZIP Code | A US ZIP code: `60601`, ZIP+4, or `2138` for one that lost its leading zero | `zip`, `lat`, `lng`, `city`, `state_id`, `state_name`, `county_fips`, `county_name`, `population`, `timezone`, `zip_area`, `approximate`, `military` | $0.001 when found; a ZIP code not found costs nothing |
| County | Look Up County | A county's FIPS code, such as `17031`, or its name and state, such as `Cook County, IL` | `county_fips`, `county_name`, `county_full`, `state_id`, `state_name`, `lat`, `lng`, `population`, `timezone` | $0.001 when found; a county not found costs nothing |
| City | Look Up City | A place's name and state, such as `Chicago, IL`, its Census place code (`1714000`) or its USGS ID (`gnis:428803`) | `city`, `city_ascii`, `type`, `state_id`, `state_name`, `county_fips`, `county_name`, `lat`, `lng`, `population`, `timezone`, `zip_count`, `zip_codes`, `place_fips`, `gnis_id` | $0.001 when found; a place not found costs nothing |

In version 1 nodes, Calculate is called Calculate Distance.

Clean Address gives each address in one spelling, split into its parts, with the ZIP code filled in when it was
missing and corrected when it was wrong (`zip4` for US buildings). `status` is `OK`; `Check` when two places fit, only
the street or the town was found, it matched a place name or the city changed; or `Not found`. `notes` say what
changed, such as `ZIP code was 60607` or `State added; ZIP code added`. `duplicate_of` is, for an address an earlier
item of the same run already had, however it was typed, that earlier address as it was given: the same building with
the same unit, or the same text. It is cleaning and standardization from map data, not USPS CASS certification. For a
whole file, Geloky's [address cleaning](https://geloky.com/geocoding/address-cleaning) tool costs $2 per 1,000
addresses.

**Extra Columns**, an option of Geocode Address and Reverse Geocode, adds the time zone (`timezone`, `utc_offset`,
`dst`; any country) and, in the US, the county (`county`, `county_fips`), the 2020 census tract and block group
(`tract`, `block_group`) and the congressional district (`district`). `match_level` comes with them. A lookup with
extra columns costs $0.002, whichever you choose.

**US Demographics**, an option of Geocode Address and Reverse Geocode, adds a `demographics` object with the US Census
Bureau's American Community Survey figures for the place's neighbourhood, as the
[API](https://geloky.com/help-api#demographics) gives them: `area` (`block group`, or `tract` where the block group has
no figures), `geoid`, `years` (`2020-2024`), `population`, `households`, `persons_per_household`, `age_median`,
`income_median` and `home_value_median` with their margins of error (`income_median_moe`, `home_value_median_moe`),
`income_100k_share`, `rent_median`, `homeowners_share`, `college_share`, `unemployment_rate` and `poverty_share`
(percentages), and `from_tract`, the figures taken from the tract because the block group has none. A place outside
the US, or found only as a city or a ZIP code, gets `area: null` and a `note` saying why, and costs nothing more; a
place with figures costs $0.001 more.

Calculate has options for the vehicle (car, truck or walking), the units (miles or kilometers) and the route
(fastest or shortest). With no road between the two ends, the distance is a straight line, `straight_line` is
`true`, and there is no travel time.

Calculate Distance Matrix measures every origin to every destination in one call: up to 500 places and 2,500 pairs by
road (10,000 in a straight line). Its options are the vehicle (car, walking or a straight line), the units and the
output: an item for each pair (the default), or one item with the `road_distance`, `travel_time` and `straight_line`
grids, a row for each origin. A pair with no road between its places has `by_road: false`, no distance and a
`message`; it costs nothing. The call's cost is on its first pair's `cost_usd` (0 on the others), so the sum is what
the call cost.

Calculate Route follows the stops in the order given. Its options are the route (fastest or shortest), the vehicle
(car, truck, walking or a straight line), the units, the route's shape to draw on a map (GeoJSON or an encoded
polyline), and the output: one item for the route with its legs (the default), or an item for each leg, with the
route's cost on the first leg.

Find Nearest Location measures every location in a straight line, then compares the 3 closest by road: the quickest
wins, or the shortest with the route option set to Shortest. Travel By can be car, walking or a straight line only.
`reason` says why a customer asked by road was matched in a straight line: `no_road` or `unavailable`. Locations given
as addresses are looked up on the first item only; the following items send the points found, so they cost nothing
again. From an expression, Locations can be a list of objects such as
`{ "name": "Brooklyn store", "address": "445 Albee Square W, Brooklyn, NY" }` or with `latitude` and `longitude`, and
`nearest_name` then gives the name.

Find ZIP Codes Within Radius lists every ZIP code whose centre lies within the radius, PO box and business ZIP codes
included, with straight-line distances. Its options are **Only Where People Live** (leaves out ZIP codes where nobody
lives), the units, and the output: one item for the place with its ZIP codes (the default), or an item for each ZIP
code, with the place's cost on the first. US ZIP codes only, Puerto Rico and the territories included.

Look Up ZIP Code, Look Up County and Look Up City (US only) give an item's row of Geloky's US ZIP code, county and
city databases, with the fields named as in the API and the databases' files, and `data_release`, the date of the data.
A county or a city is found by its name with its state; case, accents, punctuation and the word County don't matter,
and St. and Saint are the same. A name several states share, given without its state (`Springfield`), comes back with
`found: false`, `reason: ambiguous` and the `candidates`, and costs nothing; for a city a state has several of, add
its county (`Kailua, Hawaii County, HI`). A military ZIP code (APO, FPO, DPO) has no point, county or time zone. For
every row at once, the [US ZIP code](https://geloky.com/data/us-zip-codes), [county](https://geloky.com/data/us-counties)
and [city](https://geloky.com/data/us-cities) databases are for sale on geloky.com.

Every result has `found` and `cost_usd`:

- `found: false` means nothing matched, or the input was empty or not a valid point. A `message` says which. The
  workflow goes on with the next item, so one bad row doesn't stop a list.
- Empty or invalid inputs are never sent to Geloky, so they cost nothing. An address that Calculate, Calculate Route
  or Find ZIP Codes Within Radius can't find costs nothing either, and neither does a ZIP code, county or city the
  lookups don't find.
- A wrong API key or an empty wallet stops the node with an error, because you need to fix it. Turn on the node's
  **On Error → Continue** setting if you'd rather get an `error` field on each item instead.

The node can also be used as a tool by n8n's AI Agent.

## Credentials

You need a Geloky account and its API key:

1. Sign up at [geloky.com](https://geloky.com/sign-up).
2. Open the [API tab of your dashboard](https://geloky.com/dashboard/tab/api) and copy your key.
3. Top up your API wallet on the same tab. Lookups are paid from it at $0.001 each.
4. In n8n, create a **Geloky API** credential and paste the key.

n8n checks the key when you save the credential. The check is free and passes with an empty wallet too, so you can
connect first and top up later. Pressing **Change** on the API tab replaces your key; then paste the new one into the
credential.

## Compatibility

Built with `@n8n/node-cli` 0.57 and tested with n8n 2.48.6.

## Usage

A common workflow adds coordinates to a spreadsheet:

1. **Google Sheets: Get Rows** reads the addresses.
2. **Geloky: Geocode Address**, with **Address** set to an expression such as `{{ $json.Address }}`.
3. **Google Sheets: Update Row** writes `latitude` and `longitude` back to each row. Use the row number from the
   first step, for example `{{ $('Get Rows').item.json.row_number }}`.

Items are looked up one after another, about four a second. To geocode a whole spreadsheet at once, you can also
upload it to [Geloky's batch geocoding](https://geloky.com/geocoding/).

`map_url` opens the point on Geloky's map, with the same point in other formats.

<details>
<summary>An example workflow to paste into n8n</summary>

Copy this and paste it into an empty workflow, then pick your Geloky credential on both Geloky nodes.

```json
{
  "nodes": [
    { "parameters": {}, "name": "Start", "type": "n8n-nodes-base.manualTrigger", "typeVersion": 1, "position": [0, 0] },
    {
      "parameters": { "resource": "geocoding", "operation": "geocode", "address": "350 5th Ave, New York, NY 10118" },
      "name": "Geocode address", "type": "n8n-nodes-geloky.geloky", "typeVersion": 2, "position": [220, 0]
    },
    {
      "parameters": {
        "resource": "distance",
        "operation": "calculateDistance",
        "origin": "={{ $json.coordinates }}",
        "destination": "1 Liberty Plaza, New York, NY",
        "options": { "units": "km" }
      },
      "name": "Calculate distance", "type": "n8n-nodes-geloky.geloky", "typeVersion": 2, "position": [440, 0]
    }
  ],
  "connections": {
    "Start": { "main": [[{ "node": "Geocode address", "type": "main", "index": 0 }]] },
    "Geocode address": { "main": [[{ "node": "Calculate distance", "type": "main", "index": 0 }]] }
  }
}
```

</details>

## Resources

- [How to geocode addresses in n8n](https://geloky.com/blog/geocode-addresses-in-n8n), Geloky's guide to this node
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [Geloky API documentation](https://geloky.com/help-api)
- [Geloky pricing](https://geloky.com/price-api)

## Version history

- 0.5.1: The codex file names node version 2.0, as n8n's review asked. The node is unchanged.
- 0.5.0: US Demographics on Geocode Address and Reverse Geocode.
- 0.4.0: Clean Address, under Geocoding; Look Up ZIP Code, Look Up County and Look Up City, under
  ZIP Code and the new County and City resources.
- 0.3.0: Calculate Route, Find Nearest Location and Find ZIP Codes Within Radius, and Extra Columns on Geocode Address
  and Reverse Geocode. New nodes group the operations by resource; nodes in existing workflows keep their one list.
- 0.2.0: Calculate Distance Matrix. The node's icon is the corrected Geloky mark. n8n has verified the node, and the
  README says how to install it from the nodes panel.
- 0.1.3: The key check uses Geloky's REST API instead of its MCP server. It's still free, and an empty wallet still
  passes.
- 0.1.2: The README says what to do on n8n Cloud. Published through npm trusted publishing; the node is unchanged.
- 0.1.1: The node's Docs link and the credential's help link open Geloky's n8n guide.
- 0.1.0: Geocode Address, Reverse Geocode and Calculate Distance.

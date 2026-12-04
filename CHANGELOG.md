# Changelog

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

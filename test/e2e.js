'use strict';

/**
 * End-to-end test: the built node inside a real n8n (Docker), against a Geloky with local
 * test keys. Every lookup is billed to the key used.
 *
 *   npm run build
 *   GELOKY_BASE=http://localhost:1000 GELOKY_TEST_KEY=... GELOKY_EMPTY_KEY=... GELOKY_LOW_KEY=... \
 *     node test/e2e.js
 *
 * GELOKY_TEST_KEY needs about $0.06, GELOKY_EMPTY_KEY a balance of 0 and GELOKY_LOW_KEY $0.002.
 * The node always calls https://geloky.com; the test copy of dist/ points it at GELOKY_BASE.
 * n8n runs with --network host, so GELOKY_BASE must be reachable from this machine; a NAME.localhost base (a
 * worktree's own site) is added to the container's hosts file.
 * N8N_IMAGE picks the n8n version (default n8nio/n8n:2.48.6). SHOW=1 prints n8n's raw output.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE = (process.env.GELOKY_BASE || 'http://localhost:1000').replace(/\/+$/, '');
const KEYS = {
	good: process.env.GELOKY_TEST_KEY,
	empty: process.env.GELOKY_EMPTY_KEY,
	low: process.env.GELOKY_LOW_KEY,
	wrong: 'not-a-geloky-key',
};
const IMAGE = process.env.N8N_IMAGE || 'n8nio/n8n:2.48.6';
const ROOT = path.join(__dirname, '..');

for (const name of ['good', 'empty', 'low']) {
	if (!KEYS[name]) {
		console.error('Set GELOKY_TEST_KEY, GELOKY_EMPTY_KEY and GELOKY_LOW_KEY (see the top of this file).');
		process.exit(2);
	}
}
if (!fs.existsSync(path.join(ROOT, 'dist/nodes/Geloky/Geloky.node.js'))) {
	console.error('Run npm run build first.');
	process.exit(2);
}

// ─── An n8n user folder with the node in custom/, pointed at GELOKY_BASE ───────────────────

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-geloky-e2e-'));
const custom = path.join(home, 'custom', 'n8n-nodes-geloky');
fs.cpSync(path.join(ROOT, 'dist'), custom, { recursive: true });
for (const file of ['nodes/Geloky/GenericFunctions.js', 'credentials/GelokyApi.credentials.js']) {
	const p = path.join(custom, file);
	const text = fs.readFileSync(p, 'utf8');
	assert.ok(text.includes("'https://geloky.com'"), `no base URL to swap in ${file}`);
	fs.writeFileSync(p, text.split("'https://geloky.com'").join(`'${BASE}'`));
}

const credentials = Object.entries(KEYS).map(([name, apiKey]) => ({
	id: `gelokyE2e${name[0].toUpperCase()}${name.slice(1)}`.padEnd(16, 'x').slice(0, 16),
	name: `Geloky e2e ${name}`,
	type: 'gelokyApi',
	data: { apiKey },
}));
const credentialFor = (name) => {
	const c = credentials.find((x) => x.name === `Geloky e2e ${name}`);
	return { gelokyApi: { id: c.id, name: c.name } };
};

let workflowNumber = 0;
/** Manual trigger → a Code node that outputs the rows → the Geloky node. */
const workflow = (title, rows, geloky, key = 'good', settings = {}) => {
	workflowNumber += 1;
	return {
		id: `gelokyE2eWf${String(workflowNumber).padStart(5, '0')}`,
		name: `Geloky e2e: ${title}`,
		active: false,
		nodes: [
			{ id: 'a0000000-0000-4000-8000-000000000001', name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
			{
				id: 'a0000000-0000-4000-8000-000000000002',
				name: 'Rows',
				type: 'n8n-nodes-base.code',
				typeVersion: 2,
				position: [220, 0],
				parameters: { jsCode: `return ${JSON.stringify(rows.map((json) => ({ json })))};` },
			},
			{
				id: 'a0000000-0000-4000-8000-000000000003',
				name: 'Geloky',
				type: 'CUSTOM.geloky',
				// version 2 groups the operations by resource; version 1 is the one list of 0.2.0
				typeVersion: geloky.resource ? 2 : 1,
				position: [440, 0],
				parameters: geloky,
				credentials: credentialFor(key),
				...settings,
			},
		],
		connections: {
			Start: { main: [[{ node: 'Rows', type: 'main', index: 0 }]] },
			Rows: { main: [[{ node: 'Geloky', type: 'main', index: 0 }]] },
		},
		settings: { executionOrder: 'v1' },
	};
};

const CASES = [
	{
		wf: workflow(
			'geocode',
			[
				{ address: '350 5th Ave, New York, NY' },
				{ address: '   ' },
				{ address: 'qwxzv plmkq zzyt' },
				{ address: 'Eiffel Tower, Paris, France' },
			],
			{ operation: 'geocode', address: '={{ $json.address }}' },
		),
		cost: 0.003,
		check: (out) => {
			assert.equal(out.length, 4);
			assert.equal(out[0].found, true);
			assert.ok(Math.abs(out[0].latitude - 40.7484) < 0.01 && Math.abs(out[0].longitude + 73.9857) < 0.01);
			assert.match(out[0].matched_address, /350 5th/);
			assert.equal(out[0].coordinates, `${out[0].latitude},${out[0].longitude}`);
			assert.match(out[0].map_url, /\/geocoding\/lat-lon-point\/40\.\d+\/-73\.\d+$/);
			assert.equal(out[0].cost_usd, 0.001);
			assert.equal(out[1].found, false);
			assert.equal(out[1].cost_usd, 0);
			assert.match(out[1].message, /empty/);
			assert.equal(out[2].found, false);
			assert.equal(out[2].cost_usd, 0.001);
			assert.equal(out[2].latitude, null);
			assert.equal(out[3].found, true);
			assert.ok(Math.abs(out[3].latitude - 48.858) < 0.02, String(out[3].latitude));
		},
	},
	{
		wf: workflow(
			'reverse geocode',
			[
				{ lat: '40.748377', lon: '-73.984854' },
				{ lat: '140', lon: '10' },
				{ lat: '', lon: '' },
				{ lat: '48,85837', lon: '2,294481' },
			],
			{ operation: 'reverseGeocode', latitude: '={{ $json.lat }}', longitude: '={{ $json.lon }}' },
		),
		cost: 0.002,
		check: (out) => {
			assert.equal(out.length, 4);
			assert.equal(out[0].found, true);
			assert.match(out[0].address, /350 5th/);
			assert.ok(['address', 'place', 'street', 'area'].includes(out[0].type), out[0].type);
			assert.match(out[0].plus_code, /^[0-9A-Z]{8}\+[0-9A-Z]{2,}$/);
			assert.equal(out[0].cost_usd, 0.001);
			assert.equal(out[1].found, false);
			assert.equal(out[1].cost_usd, 0);
			assert.match(out[1].message, /not a point/);
			assert.equal(out[2].found, false);
			assert.equal(out[2].cost_usd, 0);
			assert.equal(out[3].found, true, 'decimal commas');
			assert.equal(out[3].latitude, 48.85837);
		},
	},
	{
		wf: workflow(
			'distance',
			[
				{ from: '40.748377,-73.984854', to: '40.7061, -74.0087' },
				{ from: '350 5th Ave, New York, NY', to: '1 Liberty Plaza, New York, NY' },
				{ from: '350 5th Ave, New York, NY', to: 'qwxzv plmkq zzyt' },
				{ from: '', to: 'Paris' },
			],
			{
				operation: 'calculateDistance',
				origin: '={{ $json.from }}',
				destination: '={{ $json.to }}',
				options: { units: 'km', vehicle: 'truck' },
			},
		),
		cost: 0.004,
		check: (out) => {
			assert.equal(out.length, 4);
			assert.equal(out[0].found, true);
			assert.equal(out[0].distance_units, 'km');
			assert.ok(out[0].distance > 3 && out[0].distance < 25, String(out[0].distance));
			assert.equal(out[0].straight_line, false);
			assert.ok(out[0].travel_time_minutes > 0);
			assert.equal(out[0].origin_address, null);
			assert.equal(out[0].cost_usd, 0.001);
			assert.equal(out[1].found, true);
			assert.match(out[1].origin_address, /350 5th/);
			assert.ok(out[1].destination_address.length > 0);
			assert.equal(out[1].cost_usd, 0.003);
			assert.equal(out[2].found, false);
			assert.match(out[2].message, /destination address was not found/);
			assert.equal(out[2].cost_usd, 0);
			assert.equal(out[3].found, false);
			assert.equal(out[3].cost_usd, 0);
		},
	},
	{
		wf: workflow(
			'distance matrix',
			[{ origins: '350 5th Ave, New York, NY|40.7128,-74.0060', destinations: '40.7061,-74.0087\n40.7306,-73.9866' }],
			{ operation: 'distanceMatrix', origins: '={{ $json.origins }}', destinations: '={{ $json.destinations }}' },
		),
		// 4 pairs by road and one address
		cost: 0.005,
		check: (out) => {
			assert.equal(out.length, 4, 'an item for each pair');
			assert.deepEqual(out.map((p) => p.destination), ['40.7061,-74.0087', '40.7306,-73.9866', '40.7061,-74.0087', '40.7306,-73.9866']);
			assert.equal(out[0].origin, '350 5th Ave, New York, NY');
			assert.match(out[0].origin_address, /350 5th/);
			assert.ok(out.every((p) => p.found && p.by_road && p.distance > 0 && p.travel_time_minutes > 0 && p.straight_line_distance > 0));
			assert.equal(out[0].distance_units, 'mi');
			assert.deepEqual(out.map((p) => p.cost_usd), [0.005, 0, 0, 0], 'the call\'s cost on its first pair');
		},
	},
	{
		wf: workflow(
			'distance matrix, one list in a straight line, as grids',
			[{ origins: '40.7128,-74.0060|40.7061,-74.0087|40.7306,-73.9866' }],
			{ operation: 'distanceMatrix', origins: '={{ $json.origins }}', options: { output: 'grids', vehicle: 'direct', units: 'km' } },
		),
		cost: 0.003,
		check: (out) => {
			assert.equal(out.length, 1);
			assert.equal(out[0].one_list, true);
			assert.equal(out[0].units, 'km');
			assert.equal(out[0].straight_line.length, 3);
			assert.deepEqual(out[0].straight_line.map((row, i) => row[i]), [0, 0, 0]);
			assert.equal(out[0].cost_usd, 0.003);
		},
	},
	{
		wf: workflow(
			'distance matrix, nothing found',
			[{ origins: 'qwxzv plmkq zzyt', destinations: '40.7061,-74.0087' }],
			{ operation: 'distanceMatrix', origins: '={{ $json.origins }}', destinations: '={{ $json.destinations }}' },
		),
		cost: 0,
		check: (out) => {
			assert.equal(out.length, 1);
			assert.equal(out[0].found, false);
			assert.match(out[0].message, /not found/);
			assert.equal(out[0].cost_usd, 0);
		},
	},
	{
		wf: workflow(
			'v2: geocode with extra columns',
			[{ address: '350 5th Ave, New York, NY' }, { address: 'qwxzv plmkq zzyt' }, { address: '' }],
			{
				resource: 'geocoding',
				operation: 'geocode',
				address: '={{ $json.address }}',
				options: { extraColumns: ['timezone', 'county'] },
			},
		),
		// a lookup with extra columns counts two, found or not
		cost: 0.004,
		check: (out) => {
			assert.equal(out.length, 3);
			assert.equal(out[0].found, true);
			assert.equal(out[0].timezone, 'America/New_York');
			assert.ok(['-05:00', '-04:00'].includes(out[0].utc_offset), String(out[0].utc_offset));
			assert.equal(out[0].county, 'New York County');
			assert.equal(out[0].county_fips, '36061');
			assert.equal(out[0].match_level, 'building');
			assert.equal('tract' in out[0], false, 'only the columns asked for');
			assert.equal(out[0].cost_usd, 0.002);
			assert.equal(out[1].found, false);
			assert.equal(out[1].timezone, null);
			assert.equal(out[1].cost_usd, 0.002);
			assert.equal(out[2].cost_usd, 0);
		},
	},
	{
		wf: workflow(
			'v2: reverse geocode with extra columns',
			[{ lat: '40.748377', lon: '-73.984854' }],
			{
				resource: 'geocoding',
				operation: 'reverseGeocode',
				latitude: '={{ $json.lat }}',
				longitude: '={{ $json.lon }}',
				options: { extraColumns: ['census', 'district'] },
			},
		),
		cost: 0.002,
		check: (out) => {
			assert.equal(out.length, 1);
			assert.equal(out[0].found, true);
			assert.match(String(out[0].tract), /^36061\d{6}$/);
			assert.match(String(out[0].block_group), /^36061\d{7}$/);
			assert.match(String(out[0].district), /^NY-\d+$/);
			assert.equal(out[0].match_level, 'point');
			assert.equal(out[0].cost_usd, 0.002);
		},
	},
	{
		wf: workflow(
			'v2: geocode with US demographics',
			[{ address: '5614 22nd Ave NW, Seattle, WA' }, { address: 'Toronto, ON, Canada' }, { address: '' }],
			{
				resource: 'geocoding',
				operation: 'geocode',
				address: '={{ $json.address }}',
				options: { demographics: true },
			},
		),
		// growth plan #22: $0.001 more only for the place with figures
		cost: 0.003,
		check: (out) => {
			assert.equal(out.length, 3);
			const d = out[0].demographics;
			assert.equal(out[0].found, true);
			assert.equal(d.area, 'block group');
			assert.match(d.geoid, /^53033\d{7}$/);
			assert.equal(d.years, '2020-2024');
			assert.ok(d.population > 0 && Number.isInteger(d.population), String(d.population));
			assert.ok(d.income_median > 0, String(d.income_median));
			assert.ok(Array.isArray(d.from_tract));
			assert.equal('timezone' in out[0], false, 'no extra columns unless asked');
			assert.equal(out[0].cost_usd, 0.002);
			assert.equal(out[1].found, true);
			assert.deepEqual(out[1].demographics, { area: null, note: 'Outside the US' });
			assert.equal(out[1].cost_usd, 0.001);
			assert.equal(out[2].demographics, null);
			assert.equal(out[2].cost_usd, 0);
		},
	},
	{
		wf: workflow(
			'v2: reverse geocode with a county and US demographics',
			[{ lat: '40.748377', lon: '-73.984854' }],
			{
				resource: 'geocoding',
				operation: 'reverseGeocode',
				latitude: '={{ $json.lat }}',
				longitude: '={{ $json.lon }}',
				options: { extraColumns: ['county'], demographics: true },
			},
		),
		cost: 0.003,
		check: (out) => {
			assert.equal(out.length, 1);
			assert.equal(out[0].found, true);
			assert.equal(out[0].county_fips, '36061');
			assert.equal(out[0].demographics.area, 'block group');
			assert.match(out[0].demographics.geoid, /^36061\d{7}$/);
			assert.ok(out[0].demographics.households > 0);
			assert.equal(out[0].cost_usd, 0.003);
		},
	},
	{
		wf: workflow(
			'v2: route through three stops, one an address',
			[{ stops: '40.748377,-73.984854\n1 Liberty Plaza, New York, NY\n40.7306,-73.9866' }],
			{ resource: 'distance', operation: 'calculateRoute', stops: '={{ $json.stops }}' },
		),
		// 2 legs and 1 address
		cost: 0.003,
		check: (out) => {
			assert.equal(out.length, 1);
			const r = out[0];
			assert.equal(r.found, true);
			assert.equal(r.legs.length, 2);
			assert.equal(r.legs[0].from, '40.748377,-73.984854');
			assert.match(r.legs[0].to_address, /Liberty/);
			assert.match(r.legs[1].from_address, /Liberty/);
			assert.equal(r.legs[0].from_address, null);
			assert.ok(Math.abs(r.distance - (r.legs[0].distance + r.legs[1].distance)) < 0.01, 'the total is the sum');
			assert.ok(r.travel_time_minutes > 0);
			assert.equal(r.straight_line, false);
			assert.equal(r.distance_units, 'mi');
			assert.equal('shape' in r, false);
			assert.equal(r.cost_usd, 0.003);
		},
	},
	{
		wf: workflow(
			'v2: route by legs, in a straight line, with its shape',
			[{ stops: '40.7128,-74.0060|40.7061,-74.0087|40.7306,-73.9866' }],
			{
				resource: 'distance',
				operation: 'calculateRoute',
				stops: '={{ $json.stops }}',
				options: { output: 'legs', vehicle: 'direct', units: 'km', shape: 'geojson' },
			},
		),
		cost: 0.002,
		check: (out) => {
			assert.equal(out.length, 2, 'an item for each leg');
			assert.deepEqual(out.map((l) => l.leg), [1, 2]);
			assert.ok(out.every((l) => l.straight_line === true && l.travel_time_minutes === null && l.distance > 0));
			assert.equal(out[0].distance_units, 'km');
			assert.deepEqual(out.map((l) => l.cost_usd), [0.002, 0]);
		},
	},
	{
		wf: workflow(
			'v2: routes that cannot be measured',
			[
				{ stops: '40.7128,-74.0060|qwxzv plmkq zzyt' },
				{ stops: '40.7128,-74.0060' },
				{ stops: Array.from({ length: 26 }, (_, k) => `40.${7000 + k},-74.0060`).join('|') },
			],
			{ resource: 'distance', operation: 'calculateRoute', stops: '={{ $json.stops }}' },
		),
		cost: 0,
		check: (out) => {
			assert.equal(out.length, 3);
			assert.ok(out.every((r) => r.found === false && r.cost_usd === 0));
			assert.match(out[0].message, /not found/);
			assert.match(out[1].message, /at least two stops/);
			assert.match(out[2].message, /up to 25 stops/);
		},
	},
	{
		wf: workflow(
			'v2: nearest location, a location address looked up once',
			[
				{ customer: '120 Franklin St, Brooklyn, NY 11222' },
				{ customer: '40.6703,-73.9790' },
				{ customer: '40.7447,-73.9485' },
				{ customer: '' },
			],
			{
				resource: 'distance',
				operation: 'findNearestLocation',
				customer: '={{ $json.customer }}',
				locations: 'Queens Plaza, Long Island City, NY\n40.7178,-73.9871\n40.6831,-73.976',
			},
		),
		// 3 road distances a customer, the customer's address once, and the location's address on the
		// first item only
		cost: 0.011,
		check: (out) => {
			assert.equal(out.length, 4);
			assert.deepEqual(out.map((c) => c.cost_usd), [0.005, 0.003, 0.003, 0]);
			assert.equal(out[0].found, true);
			assert.equal(out[0].nearest_index, 0);
			assert.equal(out[0].nearest_name, 'Queens Plaza, Long Island City, NY');
			assert.ok(out[0].nearest_address);
			assert.match(out[0].customer_address, /120 Franklin/);
			assert.equal(out[0].by_road, true);
			assert.ok(out[0].travel_time_minutes > 0 && out[0].distance > 0 && out[0].straight_line_distance > 0);
			assert.equal(out[1].nearest_index, 2);
			assert.equal(out[1].nearest_name, '40.6831,-73.976');
			assert.equal(out[1].customer_address, null);
			assert.equal(out[2].nearest_index, 0);
			assert.equal(out[2].nearest_name, 'Queens Plaza, Long Island City, NY', 'the same name after the first item');
			assert.equal(out[2].nearest_address, out[0].nearest_address, 'the address found on the first item');
			assert.equal(out[3].found, false);
			assert.match(out[3].message, /empty/);
		},
	},
	{
		wf: workflow(
			'v2: nearest location in a straight line, named locations from an expression',
			[{ customer: '40.6703,-73.9790' }],
			{
				resource: 'distance',
				operation: 'findNearestLocation',
				customer: '={{ $json.customer }}',
				locations:
					'={{ [{ "name": "Lower East Side store", "latitude": 40.7178, "longitude": -73.9871 }, { "name": "Brooklyn store", "latitude": 40.6831, "longitude": -73.976 }] }}',
				options: { vehicle: 'direct', units: 'km' },
			},
		),
		cost: 0.001,
		check: (out) => {
			assert.equal(out.length, 1);
			assert.equal(out[0].found, true);
			assert.equal(out[0].nearest_name, 'Brooklyn store');
			assert.equal(out[0].by_road, false);
			assert.equal(out[0].travel_time_minutes, null);
			assert.equal(out[0].distance, out[0].straight_line_distance);
			assert.equal(out[0].distance_units, 'km');
			assert.equal(out[0].cost_usd, 0.001);
		},
	},
	{
		wf: workflow(
			'v2: ZIP codes within a radius',
			[{ place: '60201' }, { place: '233 S Wacker Dr, Chicago, IL' }, { place: '00000' }, { place: '' }],
			{ resource: 'zipCode', operation: 'findZipCodesWithinRadius', place: '={{ $json.place }}', radius: 1 },
		),
		// a place found, and an address $0.001 more
		cost: 0.003,
		check: (out) => {
			assert.equal(out.length, 4);
			assert.equal(out[0].found, true);
			assert.equal(out[0].zip, '60201');
			assert.equal(out[0].city, 'Evanston');
			assert.ok(out[0].count >= 1 && out[0].count === out[0].zip_codes.length);
			assert.equal(out[0].zip_codes[0].zip, '60201');
			assert.equal(out[0].distance_units, 'mi');
			assert.ok(out[0].data_release);
			assert.equal(out[0].cost_usd, 0.001);
			assert.equal(out[1].found, true);
			assert.match(out[1].address, /Wacker/);
			assert.ok(out[1].zip_codes.some((z) => z.zip.startsWith('606')));
			assert.equal(out[1].cost_usd, 0.002);
			assert.equal(out[2].found, false);
			assert.match(out[2].message, /not in use/);
			assert.equal(out[2].cost_usd, 0);
			assert.equal(out[3].found, false);
			assert.equal(out[3].cost_usd, 0);
		},
	},
	{
		wf: workflow(
			'v2: ZIP codes by ZIP code, people only, in km; and a radius too big',
			[{ place: '60201', radius: 2 }, { place: '60201', radius: 170 }],
			{
				resource: 'zipCode',
				operation: 'findZipCodesWithinRadius',
				place: '={{ $json.place }}',
				radius: '={{ $json.radius }}',
				options: { output: 'zips', peopleOnly: true, units: 'km' },
			},
		),
		cost: 0.001,
		check: (out) => {
			assert.ok(out.length >= 2, String(out.length));
			const zips = out.slice(0, -1);
			assert.ok(zips.every((z) => z.found && /^\d{5}$/.test(z.zip) && z.people > 0 && z.distance_units === 'km'));
			assert.equal(zips[0].cost_usd, 0.001);
			assert.ok(zips.slice(1).every((z) => z.cost_usd === 0));
			const big = out[out.length - 1];
			assert.equal(big.found, false);
			assert.match(big.message, /up to 100 miles/);
			assert.equal(big.cost_usd, 0);
		},
	},
	{
		wf: workflow(
			'clean address',
			[
				{ address: '233 s wacker dr chicago il 60607' },
				{ address: 'n/a' },
				{ address: '233 South Wacker Drive, Chicago' },
				{ address: '   ' },
				{ address: 'Qwxzv Plmkt Rrrtyy Zzqx' },
			],
			{ resource: 'geocoding', operation: 'cleanAddress', address: '={{ $json.address }}' },
		),
		cost: 0.006,
		check: (out) => {
			assert.equal(out.length, 5);
			assert.deepEqual(
				[out[0].found, out[0].clean_address, out[0].street, out[0].unit, out[0].city, out[0].state, out[0].zip, out[0].zip4, out[0].country, out[0].country_code],
				[true, '233 S Wacker Dr, Chicago, IL 60606', '233 S Wacker Dr', null, 'Chicago', 'IL', '60606', '60606-7147', 'United States', 'US'],
			);
			assert.deepEqual([out[0].status, out[0].notes, out[0].duplicate_of, out[0].cost_usd], ['OK', 'ZIP code was 60607', null, 0.002]);
			assert.ok(Math.abs(out[0].latitude - 41.8787) < 0.01 && Math.abs(out[0].longitude + 87.6359) < 0.01);
			assert.deepEqual([out[1].found, out[1].status, out[1].notes, out[1].duplicate_of, out[1].cost_usd], [false, 'Not found', 'No address', null, 0]);
			assert.deepEqual([out[2].notes, out[2].duplicate_of, out[2].cost_usd], ['State added; ZIP code added', '233 s wacker dr chicago il 60607', 0.002]);
			assert.equal(out[3].cost_usd, 0);
			assert.match(out[3].message, /empty/);
			assert.deepEqual([out[4].found, out[4].status, out[4].latitude, out[4].cost_usd], [false, 'Not found', null, 0.002]);
		},
	},
	{
		wf: workflow(
			'look up ZIP code',
			[{ zip: '60601' }, { zip: '2138' }, { zip: '   ' }, { zip: '00000' }, { zip: 'abc' }, { zip: '09001' }],
			{ resource: 'zipCode', operation: 'lookUpZipCode', zipCode: '={{ $json.zip }}' },
		),
		cost: 0.003,
		check: (out) => {
			assert.equal(out.length, 6);
			assert.deepEqual(
				[out[0].found, out[0].zip, out[0].city, out[0].state_id, out[0].county_fips, out[0].county_name, out[0].timezone, out[0].zip_area, out[0].military, out[0].cost_usd],
				[true, '60601', 'Chicago', 'IL', '17031', 'Cook', 'America/Chicago', true, false, 0.001],
			);
			assert.ok(Math.abs(out[0].lat - 41.885) < 0.01 && Math.abs(out[0].lng + 87.6215) < 0.01);
			assert.equal(out[0].data_release, '2026-12-04');
			assert.deepEqual([out[1].input, out[1].zip, out[1].city], ['2138', '02138', 'Cambridge']);
			assert.equal(out[2].cost_usd, 0);
			assert.match(out[2].message, /empty/);
			assert.deepEqual([out[3].found, out[3].reason, out[3].cost_usd, out[3].city], [false, 'unknown_zip', 0, null]);
			assert.match(out[3].message, /not in use/);
			assert.deepEqual([out[4].found, out[4].reason], [false, 'not_a_zip']);
			assert.deepEqual([out[5].found, out[5].city, out[5].state_id, out[5].lat, out[5].military], [true, 'APO', 'AE', null, true]);
		},
	},
	{
		wf: workflow(
			'look up county',
			[{ county: 'Cook County, IL' }, { county: '6037' }, { county: 'Washington County' }, { county: 'Foo County, IL' }],
			{ resource: 'county', operation: 'lookUpCounty', county: '={{ $json.county }}' },
		),
		cost: 0.002,
		check: (out) => {
			assert.equal(out.length, 4);
			assert.deepEqual(
				[out[0].found, out[0].county_fips, out[0].county_name, out[0].county_full, out[0].state_id, out[0].timezone, out[0].cost_usd],
				[true, '17031', 'Cook', 'Cook County', 'IL', 'America/Chicago', 0.001],
			);
			assert.ok(out[0].population > 5000000);
			assert.deepEqual([out[1].county_fips, out[1].county_full], ['06037', 'Los Angeles County']);
			assert.deepEqual([out[2].found, out[2].reason, out[2].candidates.length, out[2].cost_usd], [false, 'ambiguous', 30, 0]);
			assert.equal(out[2].message, '30 counties have this name: add the state. Nothing was charged.');
			assert.deepEqual([out[3].found, out[3].reason], [false, 'unknown_county']);
		},
	},
	{
		wf: workflow(
			'look up city',
			[{ city: 'Chicago, IL' }, { city: 'Springfield' }, { city: 'gnis:428803' }, { city: 'Nowhere, IL' }],
			{ resource: 'city', operation: 'lookUpCity', city: '={{ $json.city }}' },
		),
		cost: 0.002,
		check: (out) => {
			assert.equal(out.length, 4);
			assert.deepEqual(
				[out[0].found, out[0].city, out[0].type, out[0].state_id, out[0].county_name, out[0].place_fips, out[0].cost_usd],
				[true, 'Chicago', 'city', 'IL', 'Cook', '1714000', 0.001],
			);
			assert.ok(Array.isArray(out[0].zip_codes) && out[0].zip_codes.length === out[0].zip_count && out[0].zip_codes.includes('60601'));
			assert.deepEqual([out[1].found, out[1].reason, out[1].candidates.length], [false, 'ambiguous', 22]);
			assert.match(out[1].message, /^22 places have this name: add the state/);
			assert.equal(out[2].city, 'Chicago');
			assert.deepEqual([out[3].found, out[3].reason, out[3].cost_usd], [false, 'unknown_city', 0]);
		},
	},
	{
		wf: workflow('look up ZIP code, empty wallet', [{ zip: '60601' }], { resource: 'zipCode', operation: 'lookUpZipCode', zipCode: '={{ $json.zip }}' }, 'empty'),
		error: /wallet is empty/,
	},
	{
		wf: workflow('wrong key', [{ address: 'Paris' }], { operation: 'geocode', address: '={{ $json.address }}' }, 'wrong'),
		error: /does not accept this API key/,
	},
	{
		wf: workflow(
			'wrong key, continue on fail',
			[{ address: 'Paris' }, { address: 'Lyon' }],
			{ operation: 'geocode', address: '={{ $json.address }}' },
			'wrong',
			{ onError: 'continueRegularOutput' },
		),
		check: (out) => {
			assert.equal(out.length, 2);
			assert.match(out[0].error, /does not accept this API key/);
		},
	},
	{
		wf: workflow('empty wallet', [{ address: 'Paris' }], { operation: 'geocode', address: '={{ $json.address }}' }, 'empty'),
		error: /wallet is empty/,
	},
	{
		wf: workflow(
			'short wallet',
			[{ from: 'Paris, France', to: 'Lyon, France' }],
			{ operation: 'calculateDistance', origin: '={{ $json.from }}', destination: '={{ $json.to }}' },
			'low',
		),
		error: /costs \$0\.003/,
	},
];

// ─── Run ───────────────────────────────────────────────────────────────────────────────────

const balance = (key) => {
	const out = execFileSync('curl', [
		'-s', '-X', 'POST', `${BASE}/mcp`,
		'-H', 'Content-Type: application/json',
		'-H', 'Accept: application/json, text/event-stream',
		'-H', `Authorization: Bearer ${key}`,
		'-d', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'account_balance', arguments: {} } }),
	]);
	return JSON.parse(out.toString()).result.structuredContent.balance_usd;
};

fs.writeFileSync(path.join(home, 'credentials.json'), JSON.stringify(credentials));
fs.mkdirSync(path.join(home, 'workflows'));
for (const c of CASES) {
	fs.writeFileSync(path.join(home, 'workflows', `${c.wf.id}.json`), JSON.stringify(c.wf));
}

const docker = (script) =>
	execFileSync(
		'docker',
		[
			'run', '--rm', '--network', 'host',
			...(/\.localhost$/.test(new URL(BASE).hostname) ? ['--add-host', `${new URL(BASE).hostname}:127.0.0.1`] : []),
			'-u', `${os.userInfo().uid}:${os.userInfo().gid}`,
			'-v', `${home}:/home/node/.n8n`,
			'-e', 'N8N_DIAGNOSTICS_ENABLED=false',
			'-e', 'N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=false',
			'--entrypoint', 'sh', IMAGE, '-c', script,
		],
		{ stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 },
	).toString();

docker(
	'n8n import:credentials --input=/home/node/.n8n/credentials.json >/dev/null 2>&1 && ' +
		'n8n import:workflow --separate --input=/home/node/.n8n/workflows >/dev/null 2>&1 && echo imported',
);

let failed = 0;
for (const c of CASES) {
	const before = c.cost !== undefined ? balance(KEYS.good) : null;
	let raw;
	try {
		raw = docker(`n8n execute --id=${c.wf.id} --rawOutput 2>&1; true`);
	} catch (e) {
		raw = String(e.stdout || '') + String(e.stderr || '');
	}
	if (process.env.SHOW) {
		console.log(`--- ${c.wf.name}\n${raw}`);
	}
	try {
		if (c.error) {
			assert.match(raw, c.error);
		} else {
			const start = raw.indexOf('{');
			assert.ok(start >= 0, `no JSON in n8n's output:\n${raw.slice(0, 2000)}`);
			const run = JSON.parse(raw.slice(start));
			const out = run.data.resultData.runData.Geloky[0].data.main[0].map((item) => item.json);
			c.check(out);
		}
		if (before !== null) {
			const spent = Math.round((before - balance(KEYS.good)) * 1000) / 1000;
			assert.equal(spent, c.cost, `wallet: spent ${spent}, expected ${c.cost}`);
		}
		console.log(`ok   ${c.wf.name}`);
	} catch (e) {
		failed += 1;
		console.log(`FAIL ${c.wf.name}: ${e.message}`);
	}
}

fs.rmSync(home, { recursive: true, force: true });
console.log(`${CASES.length - failed} of ${CASES.length} passed`);
process.exit(failed ? 1 : 0);

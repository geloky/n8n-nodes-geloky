import type { IDataObject, IExecuteFunctions, JsonObject } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

/**
 * Geloky's public REST API (https://geloky.com/help-api). Every call is paid from the
 * user's API wallet: $0.001 per lookup, found or not, and a distance costs $0.001 more
 * for each end given as an address.
 */
export const BASE_URL = 'https://geloky.com';
export const PRICE_USD = 0.001;
export const DASHBOARD_URL = 'https://geloky.com/dashboard/tab/api';
const USER_AGENT = 'n8n-nodes-geloky';

export const round = (value: number, digits: number): number => {
	const f = Math.pow(10, digits);
	return Math.round(value * f) / f;
};

const blank = (value: unknown): boolean =>
	value === undefined || value === null || String(value).trim() === '';

/** Geloky's page for a point: the map, the point in other formats, its address on request. */
const mapUrl = (latitude: number, longitude: number): string =>
	`${BASE_URL}/geocoding/lat-lon-point/${round(latitude, 6)}/${round(longitude, 6)}`;

/** A coordinate in decimal degrees within ±limit, also with a decimal comma; null when it isn't one. */
const coordinate = (value: unknown, limit: number): number | null => {
	const text = String(value ?? '')
		.trim()
		.replace(',', '.');
	if (!/^-?\d+(\.\d+)?$/.test(text)) {
		return null;
	}
	const n = Number(text);
	return Math.abs(n) <= limit ? n : null;
};

/** "40.748377,-73.984854", as the distance call sends each end back. */
const pointOf = (text: unknown): { latitude: number | null; longitude: number | null } => {
	const [lat, lon] = String(text ?? '').split(',');
	const latitude = Number(lat);
	const longitude = Number(lon);
	return Number.isFinite(latitude) && Number.isFinite(longitude)
		? { latitude: round(latitude, 6), longitude: round(longitude, 6) }
		: { latitude: null, longitude: null };
};

const firstRow = (data: unknown): IDataObject | null =>
	Array.isArray(data) && data.length > 0 && typeof data[0] === 'object' && data[0] !== null
		? (data[0] as IDataObject)
		: null;

type GelokyAnswer =
	| { data: unknown; notFound?: undefined }
	| { data?: undefined; notFound: string };

/**
 * GET from the REST API with the user's key, or POST a JSON body (the key stays in the query). The
 * API answers its errors with HTTP 200 and {"code": "ERROR", "message": ...}: a wrong key or an
 * empty wallet becomes an error, while "not found" and "is empty" (nothing charged) come back as
 * notFound, so one bad row doesn't stop a whole list.
 */
async function gelokyRequest(
	this: IExecuteFunctions,
	path: string,
	qs: IDataObject,
	itemIndex: number,
	body?: IDataObject,
): Promise<GelokyAnswer> {
	let response: unknown;
	try {
		response = await this.helpers.httpRequestWithAuthentication.call(this, 'gelokyApi', {
			method: body ? 'POST' : 'GET',
			url: `${BASE_URL}${path}`,
			qs,
			...(body ? { body } : {}),
			json: true,
			headers: { 'User-Agent': USER_AGENT },
		});
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
	}

	if (
		response === null ||
		typeof response !== 'object' ||
		Array.isArray(response) ||
		(response as IDataObject).code !== 'ERROR'
	) {
		return { data: response };
	}

	const message = String((response as IDataObject).message ?? '');
	if (/wrong key/i.test(message)) {
		throw new NodeApiError(this.getNode(), response as JsonObject, {
			itemIndex,
			httpCode: '401',
			message: 'Geloky does not accept this API key',
			description: `Pressing Change on the API tab of your Geloky dashboard replaces the key. Copy the current one from ${DASHBOARD_URL} into your Geloky credential.`,
		});
	}
	if (/enough funds|top up your api wallet/i.test(message)) {
		throw new NodeApiError(this.getNode(), response as JsonObject, {
			itemIndex,
			httpCode: '402',
			message: /enough funds/i.test(message)
				? 'Your Geloky API wallet is empty'
				: message.replace(/\s*Please top up your API Wallet\.?\s*$/i, ''),
			description: `Top up your API wallet at ${DASHBOARD_URL}, then run the workflow again.`,
		});
	}
	// "None of the 3 origins was found" and "Only 1 of the 4 places was found": the distance matrix's
	if (/not found|is empty|was found/i.test(message)) {
		return { notFound: message };
	}
	throw new NodeApiError(this.getNode(), response as JsonObject, {
		itemIndex,
		message: message || 'Geloky could not answer this request',
	});
}

/**
 * The extra columns of the API's `fields` parameter, in groups, and the result keys each brings
 * (https://geloky.com/help-api#extra-columns). Any of them costs one lookup more, $0.001, found or not.
 */
const EXTRA_COLUMNS: Record<string, string[]> = {
	timezone: ['timezone', 'utc_offset', 'dst'],
	county: ['county', 'county_fips'],
	census: ['tract', 'block_group'],
	district: ['district'],
};

/** The extra column groups the options ask for, in the API's order. */
const extraGroups = (options: IDataObject): string[] => {
	const asked = Array.isArray(options.extraColumns) ? (options.extraColumns as string[]) : [];
	return Object.keys(EXTRA_COLUMNS).filter((group) => asked.includes(group));
};

/**
 * The extra columns of an answer row, null each when there is no row or nothing to say (a county
 * outside the US). match_level comes with any of them.
 */
const extrasOf = (groups: string[], row: IDataObject | null): IDataObject => {
	const out: IDataObject = {};
	for (const group of groups) {
		for (const key of EXTRA_COLUMNS[group]) {
			out[key] = row && !blank(row[key]) ? row[key] : null;
		}
	}
	if (groups.length) {
		out.match_level = row && !blank(row.match_level) ? row.match_level : null;
	}
	return out;
};

/**
 * US demographics (growth plan #22): the API's demographics=1 adds a `demographics` object to an answer, the US Census
 * Bureau's figures for the place's block group (https://geloky.com/help-api#demographics), or `area` null and a
 * `note` saying why there are none, such as "Outside the US". $0.001 more only when there are figures.
 */
const wantsDemographics = (options: IDataObject): boolean => options.demographics === true;

/** The demographics object of an answer row, as the API gives it; null when it has none. */
const demographicsOf = (row: IDataObject | null): IDataObject | null =>
	row && row.demographics && typeof row.demographics === 'object' ? (row.demographics as IDataObject) : null;

/** What US demographics add to a lookup's price: $0.001 when the answer has figures. */
const demographicsPrice = (demographics: IDataObject | null): number =>
	demographics && typeof demographics.area === 'string' && demographics.area !== '' ? PRICE_USD : 0;

/** Address → latitude and longitude, with GET /api/geo/geocode; extra columns with fields=. */
export async function geocodeAddress(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	const address = String(this.getNodeParameter('address', i, '') ?? '').trim();
	const options = this.getNodeParameter('options', i, {}) as IDataObject;
	const groups = extraGroups(options);
	const demographics = wantsDemographics(options);
	const price = round((groups.length ? 2 : 1) * PRICE_USD, 3);
	const none = {
		found: false,
		address,
		latitude: null,
		longitude: null,
		coordinates: null,
		matched_address: null,
		map_url: null,
		...extrasOf(groups, null),
		...(demographics ? { demographics: null } : {}),
	};
	if (!address) {
		return {
			...none,
			cost_usd: 0,
			message: 'The address is empty, so nothing was looked up or charged.',
		};
	}

	const qs: IDataObject = { address };
	if (groups.length) {
		qs.fields = groups.join(',');
	}
	if (demographics) {
		qs.demographics = 1;
	}
	const answer = await gelokyRequest.call(this, '/api/geo/geocode', qs, i);
	const row = firstRow(answer.data);
	if (!row || blank(row.latitude)) {
		return {
			...none,
			cost_usd: price,
			message:
				answer.notFound ??
				'Geloky found no location for this address. Add the city and country, or check the spelling.',
		};
	}

	const latitude = round(Number(row.latitude), 6);
	const longitude = round(Number(row.longitude), 6);
	return {
		found: true,
		address,
		latitude,
		longitude,
		coordinates: `${latitude},${longitude}`,
		matched_address: String(row.address ?? ''),
		map_url: mapUrl(latitude, longitude),
		...extrasOf(groups, row),
		...(demographics ? { demographics: demographicsOf(row) } : {}),
		cost_usd: round(price + (demographics ? demographicsPrice(demographicsOf(row)) : 0), 3),
	};
}

/** What Clean Address adds to an item, in the order of the address cleaning tool's file. */
const CLEAN_FIELDS = ['clean_address', 'street', 'unit', 'city', 'state', 'zip', 'zip4', 'country', 'country_code'];

/** Notes of an address not found at a building: its repeats are the same text, as the server compares them. */
const NOT_A_BUILDING = ['PO box', 'A place name, not an address', 'House number not found', 'Street not found'];

const normalized = (value: unknown): string =>
	String(value ?? '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();

/**
 * Address → the address cleaned, with GET /api/geo/geocode?clean=1 (growth plan #18, B1): one spelling,
 * its parts, its point, a status and notes; $0.002, and nothing for an empty address or a placeholder
 * such as "n/a". The API compares repeats within one call only, and the node sends one item a call, so
 * duplicate_of is worked out here over the run's items: an address found at a building repeats another
 * with the same street, unit, ZIP code and country (the server's rule); any other, the same text.
 */
export async function cleanAddress(this: IExecuteFunctions, i: number, state: IDataObject): Promise<IDataObject> {
	const address = String(this.getNodeParameter('address', i, '') ?? '').trim();
	const seen = (state.cleanSeen ?? (state.cleanSeen = {})) as Record<string, string>;
	const out: IDataObject = { found: false, address };
	for (const key of CLEAN_FIELDS) {
		out[key] = null;
	}
	Object.assign(out, { latitude: null, longitude: null, status: 'Not found', notes: 'No address', duplicate_of: null });
	if (!address) {
		return { ...out, cost_usd: 0, message: 'The address is empty, so nothing was looked up or charged.' };
	}

	const answer = await gelokyRequest.call(this, '/api/geo/geocode', { address, clean: 1 }, i);
	const row = firstRow(answer.data);
	if (!row) {
		return { ...out, notes: null, cost_usd: round(2 * PRICE_USD, 3), message: answer.notFound ?? 'Geloky could not clean this address.' };
	}
	for (const key of CLEAN_FIELDS) {
		out[key] = blank(row[key]) ? null : String(row[key]);
	}
	const status = String(row.status ?? '');
	const notes = String(row.notes ?? '');
	const placeholder = status === 'Not found' && notes === 'No address';
	out.status = status || null;
	out.notes = notes || null;
	if (!blank(row.latitude) && !blank(row.longitude)) {
		out.found = true;
		out.latitude = round(Number(row.latitude), 6);
		out.longitude = round(Number(row.longitude), 6);
	}
	if (!placeholder) {
		const building =
			out.found === true &&
			out.street !== null &&
			(status === 'OK' || status === 'Check') &&
			!NOT_A_BUILDING.some((words) => notes.includes(words));
		const key = building
			? `a:${[out.street, out.unit, out.zip].map(normalized).join('|')}|${out.country_code ?? ''}`
			: `t:${normalized(address)}`;
		if (seen[key] === undefined) {
			seen[key] = address;
		} else {
			out.duplicate_of = seen[key];
		}
	}
	return { ...out, cost_usd: placeholder ? 0 : round(2 * PRICE_USD, 3) };
}

/**
 * Latitude and longitude → the nearest readable address, with GET /api/geo/reverse-geocode.
 * As in the API docs, type says how exact the address is (address, place, street or area) and
 * distance is metres from the point (null for an area).
 */
export async function reverseGeocode(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	const rawLatitude = this.getNodeParameter('latitude', i, '');
	const rawLongitude = this.getNodeParameter('longitude', i, '');
	const options = this.getNodeParameter('options', i, {}) as IDataObject;
	const groups = extraGroups(options);
	const demographics = wantsDemographics(options);
	const price = round((groups.length ? 2 : 1) * PRICE_USD, 3);
	const none = {
		found: false,
		address: null,
		type: null,
		distance_m: null,
		address_latitude: null,
		address_longitude: null,
		plus_code: null,
		map_url: null,
		...extrasOf(groups, null),
		...(demographics ? { demographics: null } : {}),
	};
	if (blank(rawLatitude) || blank(rawLongitude)) {
		return {
			...none,
			latitude: rawLatitude,
			longitude: rawLongitude,
			cost_usd: 0,
			message: 'The latitude or the longitude is empty, so nothing was looked up or charged.',
		};
	}

	const latitude = coordinate(rawLatitude, 90);
	const longitude = coordinate(rawLongitude, 180);
	if (latitude === null || longitude === null) {
		return {
			...none,
			latitude: rawLatitude,
			longitude: rawLongitude,
			cost_usd: 0,
			message:
				'This is not a point: latitude is a number from -90 to 90 and longitude from -180 to 180, in decimal degrees, such as 40.74838 and -73.98485. Nothing was charged.',
		};
	}

	const qs: IDataObject = { latlng: `${latitude},${longitude}` };
	if (groups.length) {
		qs.fields = groups.join(',');
	}
	if (demographics) {
		qs.demographics = 1;
	}
	const answer = await gelokyRequest.call(this, '/api/geo/reverse-geocode', qs, i);
	const row = firstRow(answer.data);
	if (!row || blank(row.address)) {
		return {
			...none,
			latitude,
			longitude,
			...extrasOf(groups, row),
			...(demographics ? { demographics: demographicsOf(row) } : {}),
			cost_usd: round(price + (demographics ? demographicsPrice(demographicsOf(row)) : 0), 3),
			message: answer.notFound ?? 'Geloky found no address near this point.',
		};
	}

	const hasPoint = !blank(row.latitude);
	return {
		found: true,
		latitude,
		longitude,
		address: String(row.address),
		type: row.type ?? null,
		distance_m: blank(row.distance) ? null : Number(row.distance),
		address_latitude: hasPoint ? round(Number(row.latitude), 6) : latitude,
		address_longitude: hasPoint ? round(Number(row.longitude), 6) : longitude,
		plus_code: row.plus_code ?? null,
		map_url: mapUrl(latitude, longitude),
		...extrasOf(groups, row),
		...(demographics ? { demographics: demographicsOf(row) } : {}),
		cost_usd: round(price + (demographics ? demographicsPrice(demographicsOf(row)) : 0), 3),
	};
}

/**
 * Road distance and travel time with GET /api/geo/distance, which takes either end as a point
 * or as an address and looks an address up first. An address it can't find is answered with
 * nothing charged. With no road between the ends the API measures a straight line and sends
 * time "-": then straight_line is true and there is no travel time.
 */
export async function calculateDistance(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	const origin = String(this.getNodeParameter('origin', i, '') ?? '').trim();
	const destination = String(this.getNodeParameter('destination', i, '') ?? '').trim();
	const options = this.getNodeParameter('options', i, {}) as {
		route?: string;
		units?: string;
		vehicle?: string;
	};
	const units = options.units === 'km' ? 'km' : 'ml';
	const vehicle = ['auto', 'truck', 'walk'].includes(options.vehicle ?? '')
		? options.vehicle
		: 'auto';
	const priority = options.route === 'short' ? 'short' : 'fast';

	const none = {
		found: false,
		from: origin,
		to: destination,
		distance: null,
		distance_units: units === 'km' ? 'km' : 'mi',
		travel_time_minutes: null,
		straight_line: null,
		origin_latitude: null,
		origin_longitude: null,
		origin_address: null,
		destination_latitude: null,
		destination_longitude: null,
		destination_address: null,
		cost_usd: 0,
	};
	if (!origin || !destination) {
		return {
			...none,
			message: 'The From or the To value is empty, so nothing was measured or charged.',
		};
	}

	const answer = await gelokyRequest.call(
		this,
		'/api/geo/distance',
		{ origin, destination, units, vehicle, priority },
		i,
	);
	if (answer.notFound !== undefined) {
		return { ...none, message: answer.notFound };
	}

	const row = firstRow(answer.data);
	const length = row && !blank(row.length) ? Number(row.length) : NaN;
	if (!row || !Number.isFinite(length)) {
		return {
			...none,
			message: 'Geloky could not measure this distance. Check both ends and try again.',
		};
	}
	const time = row.time !== '-' && !blank(row.time) ? Number(row.time) : NaN;
	const straight = !Number.isFinite(time);
	const o = pointOf(row.origin);
	const d = pointOf(row.destination);
	// The API adds origin_address / destination_address only for ends given as addresses.
	const addresses = ['origin_address', 'destination_address'].filter((key) => key in row).length;

	return {
		found: true,
		from: origin,
		to: destination,
		distance: round(length, 3),
		distance_units: units === 'km' ? 'km' : 'mi',
		travel_time_minutes: straight ? null : round(time, 1),
		straight_line: straight,
		origin_latitude: o.latitude,
		origin_longitude: o.longitude,
		origin_address: row.origin_address ?? null,
		destination_latitude: d.latitude,
		destination_longitude: d.longitude,
		destination_address: row.destination_address ?? null,
		cost_usd: round((1 + addresses) * PRICE_USD, 3),
	};
}

/** A list of places: one per line or separated by "|", or an array from an expression. */
const placesOf = (value: unknown): string[] =>
	(Array.isArray(value) ? value.map((v) => String(v ?? '')) : String(value ?? '').split(/[\r\n|]+/))
		.map((text) => text.trim())
		.filter((text) => text !== '');

const numberOrNull = (value: unknown): number | null =>
	value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
		? null
		: Number(value);

/**
 * The distance matrix, with POST /api/geo/distance-matrix: the road distance and travel time from
 * every origin to every destination, or within one list when Destinations is empty, and the
 * straight line. $0.001 per pair by road (in a straight line, per origin) and per address found;
 * pairs without a road, places not found and errors cost nothing. One item per pair, or one item
 * with the API's grids.
 */
export async function distanceMatrix(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const origins = placesOf(this.getNodeParameter('origins', i, ''));
	const destinations = placesOf(this.getNodeParameter('destinations', i, ''));
	const options = this.getNodeParameter('options', i, {}) as {
		vehicle?: string;
		units?: string;
		output?: string;
	};
	const vehicle = ['auto', 'walk', 'direct'].includes(options.vehicle ?? '')
		? options.vehicle
		: 'auto';
	const units = options.units === 'km' ? 'km' : 'ml';
	const unitsLabel = units === 'km' ? 'km' : 'mi';
	const oneList = destinations.length === 0;
	if (origins.length === 0 || (oneList && origins.length < 2)) {
		return [
			{
				found: false,
				origins,
				destinations,
				cost_usd: 0,
				message: oneList
					? 'A matrix needs two places: add a second origin, or destinations. Nothing was measured or charged.'
					: 'The Origins value is empty, so nothing was measured or charged.',
			},
		];
	}

	const body: IDataObject = { origins, vehicle, units };
	if (!oneList) {
		body.destinations = destinations;
	}
	const answer = await gelokyRequest.call(this, '/api/geo/distance-matrix', {}, i, body);
	if (answer.notFound !== undefined) {
		return [{ found: false, origins, destinations, cost_usd: 0, message: answer.notFound }];
	}
	const data = (answer.data ?? {}) as IDataObject;
	const lines = data.straight_line as Array<Array<number | null>> | undefined;
	if (!Array.isArray(lines) || lines.length !== origins.length) {
		return [
			{
				found: false,
				origins,
				destinations,
				cost_usd: 0,
				message: 'Geloky could not measure this matrix. Check the places and try again.',
			},
		];
	}
	const cost = round(Number(data.cost_usd ?? 0), 3);
	if (options.output === 'grids') {
		return [{ found: true, ...data, units: unitsLabel, cost_usd: cost }];
	}

	const from = (data.origins ?? []) as IDataObject[];
	const to = (data.destinations ?? []) as IDataObject[];
	const road = vehicle !== 'direct';
	const roads = (data.road_distance ?? []) as Array<Array<number | null>>;
	const times = (data.travel_time ?? []) as Array<Array<number | null>>;
	const busy = new Set(
		((data.unavailable ?? []) as Array<[number, number]>).map(([o, d]) => `${o}:${d}`),
	);
	const pairs: IDataObject[] = [];
	from.forEach((o, a) => {
		to.forEach((d, b) => {
			if (oneList && a === b) {
				return;
			}
			const found = o.found === true && d.found === true;
			const length = road ? numberOrNull(roads[a]?.[b]) : null;
			const line = numberOrNull(lines[a]?.[b]);
			const pair: IDataObject = {
				origin: String(o.name ?? origins[a]),
				destination: String(d.name ?? destinations[b] ?? origins[b]),
				found,
				distance: road ? length : line,
				distance_units: unitsLabel,
				travel_time_minutes: road && length !== null ? numberOrNull(times[a]?.[b]) : null,
				by_road: road && length !== null,
				straight_line_distance: line,
				origin_latitude: numberOrNull(o.latitude),
				origin_longitude: numberOrNull(o.longitude),
				origin_address: o.address ?? null,
				destination_latitude: numberOrNull(d.latitude),
				destination_longitude: numberOrNull(d.longitude),
				destination_address: d.address ?? null,
				cost_usd: 0,
			};
			if (!found) {
				pair.message =
					o.found !== true ? 'The origin was not found.' : 'The destination was not found.';
			} else if (road && length === null) {
				pair.message = busy.has(`${a}:${b}`)
					? 'Routing was busy: only the straight line was measured, at no charge. Run it again for the road distance.'
					: 'No road leads between these places: only the straight line was measured, at no charge.';
			}
			pairs.push(pair);
		});
	});
	// The call's cost on its first pair, 0 on the others: summing cost_usd over the items gives
	// what the call cost.
	if (pairs.length) {
		pairs[0].cost_usd = cost;
	}
	return pairs;
}

/** Stops a route call takes, as the API's Distance::ROUTE_MAX_POINTS */
const ROUTE_MAX_STOPS = 25;

/**
 * A route through 2 to 25 stops in the order given, with GET /api/geo/route: each stop a point or
 * an address, looked up first. $0.001 per leg and per different address; a stop not found is
 * answered with nothing charged. One item for the route with its legs, or one item per leg.
 */
export async function calculateRoute(this: IExecuteFunctions, i: number): Promise<IDataObject[]> {
	const stops = placesOf(this.getNodeParameter('stops', i, ''));
	const options = this.getNodeParameter('options', i, {}) as {
		output?: string;
		route?: string;
		shape?: string;
		units?: string;
		vehicle?: string;
	};
	const priority = options.route === 'short' ? 'short' : 'fast';
	const vehicle = ['auto', 'truck', 'walk', 'direct'].includes(options.vehicle ?? '')
		? options.vehicle
		: 'auto';
	const units = options.units === 'km' ? 'km' : 'ml';
	const unitsLabel = units === 'km' ? 'km' : 'mi';
	const geometry = ['geojson', 'polyline'].includes(options.shape ?? '') ? options.shape : 'none';
	const none = {
		found: false,
		stops,
		distance: null,
		distance_units: unitsLabel,
		travel_time_minutes: null,
		straight_line: null,
		legs: [],
		cost_usd: 0,
	};
	if (stops.length < 2) {
		return [
			{
				...none,
				message: stops.length
					? 'A route needs at least two stops, so nothing was measured or charged.'
					: 'The Stops value is empty, so nothing was measured or charged.',
			},
		];
	}
	if (stops.length > ROUTE_MAX_STOPS) {
		return [
			{
				...none,
				message: `A route takes up to ${ROUTE_MAX_STOPS} stops; this one has ${stops.length}. Nothing was measured or charged.`,
			},
		];
	}

	// a JSON array, so an address may hold a "|"
	const answer = await gelokyRequest.call(
		this,
		'/api/geo/route',
		{ points: JSON.stringify(stops), priority, vehicle, units, geometry },
		i,
	);
	if (answer.notFound !== undefined) {
		return [{ ...none, message: answer.notFound }];
	}
	const data = (answer.data ?? {}) as IDataObject;
	const rawLegs = (Array.isArray(data.legs) ? data.legs : []) as IDataObject[];
	if (rawLegs.length !== stops.length - 1) {
		return [
			{ ...none, message: 'Geloky could not measure this route. Check the stops and try again.' },
		];
	}

	// A stop given as an address comes back with the address found: origin_address on the leg it
	// starts, destination_address on the last. The API charges each different address once.
	const addresses = new Set<string>();
	stops.forEach((stop, k) => {
		const leg = rawLegs[Math.min(k, rawLegs.length - 1)];
		if (k < rawLegs.length ? 'origin_address' in leg : 'destination_address' in leg) {
			addresses.add(stop);
		}
	});
	const cost = round((rawLegs.length + addresses.size) * PRICE_USD, 3);
	const minutes = (value: unknown): number | null =>
		value !== '-' && !blank(value) && Number.isFinite(Number(value))
			? round(Number(value), 1)
			: null;
	const legs: IDataObject[] = rawLegs.map((leg, k) => {
		const from = pointOf(leg.origin);
		const to = pointOf(leg.destination);
		return {
			leg: k + 1,
			from: stops[k],
			to: stops[k + 1],
			distance: round(Number(leg.length), 3),
			travel_time_minutes: minutes(leg.time),
			from_latitude: from.latitude,
			from_longitude: from.longitude,
			from_address: leg.origin_address ?? null,
			to_latitude: to.latitude,
			to_longitude: to.longitude,
			to_address: leg.destination_address ?? null,
		};
	});
	const total = (data.total ?? {}) as IDataObject;
	const time = minutes(total.time);
	const straight = data.source === 'direct' || time === null;

	if (options.output === 'legs') {
		// the call's cost on the first leg, 0 on the others: their sum is what the route cost
		return legs.map((leg, k) => ({
			found: true,
			...leg,
			distance_units: unitsLabel,
			straight_line: straight,
			cost_usd: k === 0 ? cost : 0,
		}));
	}
	return [
		{
			found: true,
			stops,
			distance: round(Number(total.length), 3),
			distance_units: unitsLabel,
			travel_time_minutes: straight ? null : time,
			straight_line: straight,
			legs,
			...(geometry !== 'none' ? { shape: data.geometry ?? null } : {}),
			cost_usd: cost,
		},
	];
}

/**
 * Locations as the nearest-location call takes them: from text, one per line or separated by "|";
 * from an expression, a list of text or of objects with a name and an address, or a name, latitude
 * and longitude (a JSON array as text works too).
 */
const locationsOf = (value: unknown): unknown[] => {
	let list: unknown = value;
	if (typeof value === 'string' && value.trim().startsWith('[')) {
		try {
			list = JSON.parse(value);
		} catch {
			list = value;
		}
	}
	if (!Array.isArray(list)) {
		return placesOf(list);
	}
	return list
		.map((item) =>
			item !== null && typeof item === 'object' && !Array.isArray(item)
				? (item as IDataObject)
				: String(item ?? '').trim(),
		)
		.filter((item) => item !== '');
};

/** What the API names a location: its name, else the text sent (Nearest::apiEntry). */
const locationName = (location: unknown): string => {
	if (location !== null && typeof location === 'object') {
		const o = location as IDataObject;
		if (!blank(o.name)) {
			return String(o.name).trim();
		}
		return blank(o.address) ? `${o.latitude},${o.longitude}` : String(o.address).trim();
	}
	return String(location ?? '').trim();
};

type NearestMemo = { locations: unknown[]; addresses: Record<number, string> };

/**
 * The nearest of a list of locations, such as stores or warehouses, for each item's customer,
 * with POST /api/geo/nearest-location: every location in a straight line, then the 3 closest by
 * road. $0.003 a customer by road, $0.001 in a straight line, and $0.001 per different address.
 *
 * Locations sent as addresses are looked up, and charged, on every call, so the first call's
 * points for them (location_addresses) go in their place on the following items of the run.
 */
export async function findNearestLocation(
	this: IExecuteFunctions,
	i: number,
	state: IDataObject,
): Promise<IDataObject> {
	const customer = String(this.getNodeParameter('customer', i, '') ?? '').trim();
	const sent = locationsOf(this.getNodeParameter('locations', i, ''));
	const options = this.getNodeParameter('options', i, {}) as {
		route?: string;
		units?: string;
		vehicle?: string;
	};
	const vehicle = ['auto', 'walk', 'direct'].includes(options.vehicle ?? '')
		? options.vehicle
		: 'auto';
	const priority = options.route === 'short' ? 'short' : 'fast';
	const units = options.units === 'km' ? 'km' : 'ml';
	const none = {
		found: false,
		customer,
		latitude: null,
		longitude: null,
		customer_address: null,
		nearest_index: null,
		nearest_name: null,
		nearest_latitude: null,
		nearest_longitude: null,
		nearest_address: null,
		distance: null,
		distance_units: units === 'km' ? 'km' : 'mi',
		travel_time_minutes: null,
		by_road: null,
		straight_line_distance: null,
		reason: null,
		cost_usd: 0,
	};
	if (!customer) {
		return { ...none, message: 'The customer is empty, so nothing was looked up or charged.' };
	}
	if (sent.length === 0) {
		return {
			...none,
			message: 'The Locations value is empty, so nothing was looked up or charged.',
		};
	}

	const memos = (state.nearest ?? (state.nearest = {})) as IDataObject;
	const memoKey = JSON.stringify(sent);
	const memo = memos[memoKey] as NearestMemo | undefined;
	const answer = await gelokyRequest.call(this, '/api/geo/nearest-location', {}, i, {
		customers: [customer],
		locations: memo ? memo.locations : sent,
		vehicle,
		priority,
		units,
	});
	if (answer.notFound !== undefined) {
		return { ...none, message: answer.notFound };
	}
	const data = (answer.data ?? {}) as IDataObject;
	const cost = round(Number(data.cost_usd ?? 0), 3);

	let addresses = memo ? memo.addresses : {};
	if (!memo) {
		const locations = [...sent];
		addresses = {};
		for (const place of (Array.isArray(data.location_addresses)
			? data.location_addresses
			: []) as IDataObject[]) {
			const index = Number(place.index);
			if (
				place.found === true &&
				Number.isInteger(index) &&
				index >= 0 &&
				index < locations.length
			) {
				locations[index] = {
					name: locationName(sent[index]),
					latitude: Number(place.latitude),
					longitude: Number(place.longitude),
				};
				addresses[index] = String(place.address ?? '');
			}
		}
		memos[memoKey] = { locations, addresses } as unknown as IDataObject;
	}

	const result = ((Array.isArray(data.results) ? data.results : []) as IDataObject[])[0];
	const nearest = (result?.nearest ?? null) as IDataObject | null;
	if (!result || result.found !== true || !nearest) {
		return {
			...none,
			cost_usd: cost,
			message:
				'Geloky found no location for this customer. Add the city and country, or check the spelling.',
		};
	}
	const index = Number(nearest.index);
	const byRoad = result.by_road === true;
	return {
		found: true,
		customer,
		latitude: numberOrNull(result.latitude),
		longitude: numberOrNull(result.longitude),
		customer_address: result.address ?? null,
		nearest_index: index,
		nearest_name: nearest.name ?? null,
		nearest_latitude: numberOrNull(nearest.latitude),
		nearest_longitude: numberOrNull(nearest.longitude),
		nearest_address: nearest.address ?? addresses[index] ?? null,
		distance: byRoad ? numberOrNull(result.road_distance) : numberOrNull(result.straight_line),
		distance_units: none.distance_units,
		travel_time_minutes: byRoad ? numberOrNull(result.travel_time) : null,
		by_road: byRoad,
		straight_line_distance: numberOrNull(result.straight_line),
		reason: result.reason ?? null,
		cost_usd: cost,
	};
}

/** The largest radius, as the API's ZipRadius::MAX_MILES */
const ZIP_MAX_MILES = 100;

/**
 * Every US ZIP code within a radius of a ZIP code, an address or a point, nearest first, with
 * GET /api/geo/zip-radius. $0.001 a place found and $0.001 an address; places not found cost
 * nothing. One item for the place with its ZIP codes, or one item per ZIP code.
 */
export async function findZipCodesWithinRadius(
	this: IExecuteFunctions,
	i: number,
): Promise<IDataObject[]> {
	const place = String(this.getNodeParameter('place', i, '') ?? '').trim();
	const radius = Number(this.getNodeParameter('radius', i, 10));
	const options = this.getNodeParameter('options', i, {}) as {
		output?: string;
		peopleOnly?: boolean;
		units?: string;
	};
	const units = options.units === 'km' ? 'km' : 'ml';
	const unitsLabel = units === 'km' ? 'km' : 'mi';
	const most = units === 'km' ? ZIP_MAX_MILES * 1.609344 : ZIP_MAX_MILES;
	const none = {
		found: false,
		place,
		zip: null,
		city: null,
		state: null,
		address: null,
		latitude: null,
		longitude: null,
		radius: Number.isFinite(radius) ? radius : null,
		distance_units: unitsLabel,
		count: 0,
		people: null,
		zip_codes: [],
		cost_usd: 0,
	};
	if (!place) {
		return [{ ...none, message: 'The place is empty, so nothing was looked up or charged.' }];
	}
	if (!Number.isFinite(radius) || radius <= 0 || radius > most + 1e-9) {
		return [
			{
				...none,
				message: `The radius must be more than 0 and up to ${ZIP_MAX_MILES} miles (160.9 km). Nothing was looked up or charged.`,
			},
		];
	}

	const qs: IDataObject = { place, radius, units };
	if (options.peopleOnly === true) {
		qs.people_only = 'true';
	}
	const answer = await gelokyRequest.call(this, '/api/geo/zip-radius', qs, i);
	if (answer.notFound !== undefined) {
		return [{ ...none, message: answer.notFound }];
	}
	const data = (answer.data ?? {}) as IDataObject;
	const cost = round(Number(data.cost_usd ?? 0), 3);
	const result = ((Array.isArray(data.results) ? data.results : []) as IDataObject[])[0];
	if (!result || result.found !== true) {
		return [
			{
				...none,
				cost_usd: cost,
				message:
					result?.reason === 'unknown_zip'
						? 'This ZIP code is not in use, so nothing was charged.'
						: 'Geloky found no place for this address, so nothing was charged. Add the city and state, or check the spelling.',
			},
		];
	}

	const zips = (Array.isArray(result.zip_codes) ? result.zip_codes : []) as IDataObject[];
	const latitude = numberOrNull(result.latitude);
	const longitude = numberOrNull(result.longitude);
	if (options.output === 'zips') {
		if (zips.length === 0) {
			return [
				{
					found: true,
					place,
					zip: null,
					city: null,
					state: null,
					distance: null,
					distance_units: unitsLabel,
					people: null,
					place_latitude: latitude,
					place_longitude: longitude,
					cost_usd: cost,
					message: 'No ZIP code has its centre within this radius.',
				},
			];
		}
		// the call's cost on the first ZIP code, 0 on the others: their sum is what the place cost
		return zips.map((z, k) => ({
			found: true,
			place,
			zip: z.zip ?? null,
			city: z.city ?? null,
			state: z.state ?? null,
			distance: numberOrNull(z.distance),
			distance_units: unitsLabel,
			people: numberOrNull(z.people),
			place_latitude: latitude,
			place_longitude: longitude,
			cost_usd: k === 0 ? cost : 0,
		}));
	}
	return [
		{
			found: true,
			place,
			zip: result.zip ?? null,
			city: result.city ?? null,
			state: result.state ?? null,
			address: result.address ?? null,
			latitude,
			longitude,
			radius: numberOrNull(result.radius) ?? radius,
			distance_units: unitsLabel,
			count: numberOrNull(result.count) ?? zips.length,
			people: numberOrNull(result.people),
			zip_codes: zips,
			data_release: data.release ?? null,
			cost_usd: cost,
		},
	];
}

/**
 * The US data lookups (growth plan #25): what each asks the API for, the fields of an item found, as the API names
 * them, and why an item was not found, in words.
 */
const LOOKUPS: Record<
	'zip' | 'county' | 'city',
	{ path: string; param: string; one: string; fields: string[] }
> = {
	zip: {
		path: '/api/geo/zip-lookup',
		param: 'zip',
		one: 'ZIP code',
		fields: ['zip', 'lat', 'lng', 'city', 'state_id', 'state_name', 'county_fips', 'county_name', 'population',
			'timezone', 'zip_area', 'approximate', 'military'],
	},
	county: {
		path: '/api/geo/county-lookup',
		param: 'county',
		one: 'county',
		fields: ['county_fips', 'county_name', 'county_full', 'state_id', 'state_name', 'lat', 'lng', 'population',
			'timezone'],
	},
	city: {
		path: '/api/geo/city-lookup',
		param: 'city',
		one: 'place',
		fields: ['city', 'city_ascii', 'type', 'state_id', 'state_name', 'county_fips', 'county_name', 'lat', 'lng',
			'population', 'timezone', 'zip_count', 'zip_codes', 'place_fips', 'gnis_id'],
	},
};

const LOOKUP_REASONS: Record<string, string> = {
	not_a_zip: 'This is not a ZIP code: write 5 digits, such as 60601, or ZIP+4. Nothing was charged.',
	unknown_zip: 'This ZIP code is not in use, so nothing was charged.',
	not_a_county: 'This is not a county: write a FIPS code, such as 17031, or a name with its state, such as Cook County, IL. Nothing was charged.',
	unknown_fips: 'No county has this FIPS code, so nothing was charged.',
	unknown_county: 'No county of this name is in that state, so nothing was charged.',
	not_a_city: 'This is not a place: write a name with its state, such as Chicago, IL, a Census place code or a USGS ID. Nothing was charged.',
	unknown_code: 'No place has this Census place code or USGS ID, so nothing was charged.',
	unknown_city: 'No place of this name is there, so nothing was charged.',
	unknown_state: 'The state was not recognized: write it as IL or Illinois. Nothing was charged.',
};

/**
 * One US ZIP code, county or place → its row of Geloky's US database, with GET /api/geo/zip-lookup, county-lookup or
 * city-lookup. $0.001 when it is found; an item not found costs nothing and comes back with found: false, its
 * reason, and for a name several states share, the candidates.
 */
async function lookUp(this: IExecuteFunctions, kind: 'zip' | 'county' | 'city', parameter: string, i: number): Promise<IDataObject> {
	const spec = LOOKUPS[kind];
	const input = String(this.getNodeParameter(parameter, i, '') ?? '').trim();
	const none: IDataObject = { found: false, input };
	for (const field of spec.fields) {
		none[field] = null;
	}
	if (!input) {
		return { ...none, cost_usd: 0, message: `The ${spec.one} is empty, so nothing was looked up or charged.` };
	}
	const answer = await gelokyRequest.call(this, spec.path, { [spec.param]: input }, i);
	if (answer.notFound !== undefined) {
		return { ...none, cost_usd: 0, message: answer.notFound };
	}
	const data = (answer.data ?? {}) as IDataObject;
	const result = ((Array.isArray(data.results) ? data.results : []) as IDataObject[])[0];
	if (!result || result.found !== true) {
		const reason = String(result?.reason ?? '');
		const candidates = Array.isArray(result?.candidates) ? (result?.candidates as IDataObject[]) : [];
		if (reason === 'ambiguous') {
			const states = new Set(candidates.map((c) => String(c.state_id)));
			return {
				...none,
				reason,
				candidates,
				cost_usd: 0,
				message: `${candidates.length} ${kind === 'county' ? 'counties' : 'places'} have this name: add ${kind === 'city' && states.size === 1 ? 'the county, such as Kailua, Hawaii County, HI' : 'the state'}. Nothing was charged.`,
			};
		}
		return { ...none, reason: reason || null, cost_usd: 0, message: LOOKUP_REASONS[reason] ?? `Geloky found no such ${spec.one}, so nothing was charged.` };
	}
	const out: IDataObject = { found: true, input };
	for (const field of spec.fields) {
		out[field] = result[field] === undefined ? null : result[field];
	}
	return { ...out, data_release: data.release ?? null, cost_usd: round(Number(data.cost_usd ?? 0), 3) };
}

export async function lookUpZipCode(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	return lookUp.call(this, 'zip', 'zipCode', i);
}

export async function lookUpCounty(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	return lookUp.call(this, 'county', 'county', i);
}

export async function lookUpCity(this: IExecuteFunctions, i: number): Promise<IDataObject> {
	return lookUp.call(this, 'city', 'city', i);
}

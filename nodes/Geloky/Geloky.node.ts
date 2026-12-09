import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	calculateDistance,
	calculateRoute,
	cleanAddress,
	distanceMatrix,
	findNearestLocation,
	findZipCodesWithinRadius,
	geocodeAddress,
	lookUpCity,
	lookUpCounty,
	lookUpZipCode,
	reverseGeocode,
} from './GenericFunctions';

/**
 * Programmatic rather than declarative: an empty or invalid input must not reach the API (every
 * call is charged), and the API's HTTP 200 error answers must become either a "not found" item
 * (nothing charged, the list goes on) or a real error (wrong key, empty wallet).
 *
 * Items go one at a time. Parallel calls with one key were undercharged by the API
 * (19 Nov 2026: five at once were billed as one), so don't add concurrency until that is fixed.
 */
const OPERATIONS: Record<
	string,
	// state lives for one run of the node: what an operation learns on one item for the next
	(this: IExecuteFunctions, i: number, state: IDataObject) => Promise<IDataObject | IDataObject[]>
> = {
	calculateDistance,
	calculateRoute,
	cleanAddress,
	distanceMatrix,
	findNearestLocation,
	findZipCodesWithinRadius,
	geocode: geocodeAddress,
	lookUpCity,
	lookUpCounty,
	lookUpZipCode,
	reverseGeocode,
};

/** Units for the operations that measure */
const UNITS_OPTION = {
	displayName: 'Units',
	name: 'units',
	type: 'options' as const,
	options: [
		{ name: 'Kilometers', value: 'km' },
		{ name: 'Miles', value: 'ml' },
	],
	default: 'ml',
};

/** The route to prefer by road */
const ROUTE_OPTION = {
	displayName: 'Route',
	name: 'route',
	type: 'options' as const,
	options: [
		{ name: 'Fastest', value: 'fast' },
		{ name: 'Shortest', value: 'short' },
	],
	default: 'fast',
	description: 'Whether to take the quickest route or the shortest one',
};

/** Extra columns for Geocode Address and Reverse Geocode: the API's fields= */
const EXTRA_COLUMNS_OPTION = {
	displayName: 'Extra Columns',
	name: 'extraColumns',
	type: 'multiOptions' as const,
	options: [
		{
			name: 'Census Tract and Block Group',
			value: 'census',
			description: 'The 2020 census tract and block group. US only.',
		},
		{
			name: 'Congressional District',
			value: 'district',
			description: 'The district of the 120th Congress, such as NY-12. US only.',
		},
		{
			name: 'County',
			value: 'county',
			description: "The county's name and its 5-digit FIPS code. US only.",
		},
		{
			name: 'Time Zone',
			value: 'timezone',
			description:
				'The time zone, its UTC offset and whether it keeps daylight saving time. Any country.',
		},
	],
	default: [],
	description:
		'Columns to add to each result, for $0.001 more a lookup whichever you choose. match_level comes with them.',
};

/** US demographics for Geocode Address and Reverse Geocode: the API's demographics=1 (growth plan #22) */
const DEMOGRAPHICS_OPTION = {
	displayName: 'US Demographics',
	name: 'demographics',
	type: 'boolean' as const,
	default: false,
	description:
		"Whether to add the US Census Bureau's figures for the place's neighbourhood: population, households, median age, income and home value (with margins of error), rent, homeowners, education, unemployment and poverty. US only. $0.001 more when figures are found.",
};

export class Geloky implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Geloky',
		name: 'geloky',
		icon: { light: 'file:../../icons/geloky.light.svg', dark: 'file:../../icons/geloky.dark.svg' },
		group: ['transform'],
		version: [1, 2],
		defaultVersion: 2,
		subtitle:
			'={{ {"calculateDistance": "Calculate distance", "calculateRoute": "Calculate route", "cleanAddress": "Clean address", "distanceMatrix": "Distance matrix", "findNearestLocation": "Find nearest location", "findZipCodesWithinRadius": "ZIP codes within radius", "geocode": "Geocode address", "lookUpCity": "Look up city", "lookUpCounty": "Look up county", "lookUpZipCode": "Look up ZIP code", "reverseGeocode": "Reverse geocode"}[$parameter["operation"]] }}',
		description:
			'Geocode and clean addresses, reverse geocode coordinates, measure distances and routes, find the nearest location or the ZIP codes within a radius, and look up US ZIP codes, counties and cities with Geloky',
		defaults: {
			name: 'Geloky',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'gelokyApi',
				required: true,
			},
		],
		properties: [
			// Version 2 groups the operations by resource. Version 1, the one list of 0.1.x and 0.2.0, stays
			// for the workflows that use it; the fields below show by operation, the same in both.
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: { '@version': [2] },
				},
				options: [
					{ name: 'City', value: 'city' },
					{ name: 'County', value: 'county' },
					{ name: 'Distance', value: 'distance' },
					{ name: 'Geocoding', value: 'geocoding' },
					{ name: 'ZIP Code', value: 'zipCode' },
				],
				default: 'geocoding',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: { '@version': [2], resource: ['city'] },
				},
				options: [
					{
						name: 'Look Up City',
						value: 'lookUpCity',
						description:
							"Get a US city's, town's or place's type, county, centre point, population, time zone and ZIP codes",
						action: 'Look up a city',
					},
				],
				default: 'lookUpCity',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: { '@version': [2], resource: ['county'] },
				},
				options: [
					{
						name: 'Look Up County',
						value: 'lookUpCounty',
						description:
							"Get a US county's FIPS code, names, state, centre point, population and time zone",
						action: 'Look up a county',
					},
				],
				default: 'lookUpCounty',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: { '@version': [2], resource: ['geocoding'] },
				},
				options: [
					{
						name: 'Clean Address',
						value: 'cleanAddress',
						description:
							'Get an address in one spelling, split into street, unit, city, state, ZIP code and country, with a status, notes and its repeats',
						action: 'Clean an address',
					},
					{
						name: 'Geocode Address',
						value: 'geocode',
						description: 'Get the latitude and longitude of an address, a place or a postal code',
						action: 'Geocode an address',
					},
					{
						name: 'Reverse Geocode',
						value: 'reverseGeocode',
						description: 'Get the nearest street address to a latitude and longitude',
						action: 'Reverse geocode coordinates',
					},
				],
				default: 'geocode',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: { '@version': [2], resource: ['distance'] },
				},
				options: [
					{
						name: 'Calculate',
						value: 'calculateDistance',
						description: 'Get the road distance and travel time between two addresses or points',
						action: 'Calculate the distance between two places',
					},
					{
						name: 'Calculate Distance Matrix',
						value: 'distanceMatrix',
						description:
							'Get the road distance and travel time from every origin to every destination, or within one list',
						action: 'Calculate a distance matrix',
					},
					{
						name: 'Calculate Route',
						value: 'calculateRoute',
						description:
							'Get the road route through 2 to 25 stops in the order given: each leg and the total distance and travel time',
						action: 'Calculate a route through several stops',
					},
					{
						name: 'Find Nearest Location',
						value: 'findNearestLocation',
						description:
							'Find which of your locations, such as stores or warehouses, is nearest to a customer by road',
						action: 'Find the nearest location to a customer',
					},
				],
				default: 'calculateDistance',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: { '@version': [2], resource: ['zipCode'] },
				},
				options: [
					{
						name: 'Find ZIP Codes Within Radius',
						value: 'findZipCodesWithinRadius',
						description:
							'Get every US ZIP code within a radius of a ZIP code, an address or a point, nearest first',
						action: 'Find the ZIP codes within a radius',
					},
					{
						name: 'Look Up ZIP Code',
						value: 'lookUpZipCode',
						description:
							"Get a US ZIP code's centre point, city, state, county, population and time zone",
						action: 'Look up a ZIP code',
					},
				],
				default: 'findZipCodesWithinRadius',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: { '@version': [1] },
				},
				options: [
					{
						name: 'Calculate Distance',
						value: 'calculateDistance',
						description: 'Get the road distance and travel time between two addresses or points',
						action: 'Calculate the distance between two places',
					},
					{
						name: 'Calculate Distance Matrix',
						value: 'distanceMatrix',
						description:
							'Get the road distance and travel time from every origin to every destination, or within one list',
						action: 'Calculate a distance matrix',
					},
					{
						name: 'Geocode Address',
						value: 'geocode',
						description: 'Get the latitude and longitude of an address, a place or a postal code',
						action: 'Geocode an address',
					},
					{
						name: 'Reverse Geocode',
						value: 'reverseGeocode',
						description: 'Get the nearest street address to a latitude and longitude',
						action: 'Reverse geocode coordinates',
					},
				],
				default: 'geocode',
			},

			// Geocode Address
			{
				displayName: 'Address',
				name: 'address',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 350 5th Ave, New York, NY 10118',
				description:
					'A full address works best: street, city, postal code and country. A place name or a postal code works too. Each lookup costs $0.001 from your Geloky API wallet, found or not.',
				displayOptions: {
					show: {
						operation: ['geocode'],
					},
				},
			},

			// Clean Address
			{
				displayName: 'Address',
				name: 'address',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 233 s wacker dr chicago il 60607',
				description:
					'The address as it was typed, in any country. Each address costs $0.002 from your Geloky API wallet, found or not; an empty one or a placeholder such as n/a costs nothing. Cleaning from map data, not USPS CASS certification.',
				displayOptions: {
					show: {
						operation: ['cleanAddress'],
					},
				},
			},

			// Reverse Geocode
			{
				displayName: 'Latitude',
				name: 'latitude',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 40.74838',
				description: 'In decimal degrees, from -90 to 90',
				displayOptions: {
					show: {
						operation: ['reverseGeocode'],
					},
				},
			},
			{
				displayName: 'Longitude',
				name: 'longitude',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. -73.98485',
				description:
					'In decimal degrees, from -180 to 180. Each lookup costs $0.001 from your Geloky API wallet, found or not.',
				displayOptions: {
					show: {
						operation: ['reverseGeocode'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: {
					show: {
						operation: ['geocode', 'reverseGeocode'],
					},
				},
				options: [EXTRA_COLUMNS_OPTION, DEMOGRAPHICS_OPTION],
			},

			// Calculate Distance
			{
				displayName: 'From',
				name: 'origin',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 350 5th Ave, New York, NY or 40.74838,-73.98485',
				description:
					'An address, or a latitude and longitude separated by a comma. Geloky looks an address up first, for $0.001 more; if it cannot find it, nothing is charged.',
				displayOptions: {
					show: {
						operation: ['calculateDistance'],
					},
				},
			},
			{
				displayName: 'To',
				name: 'destination',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 1 Liberty Plaza, New York, NY or 40.70950,-74.01060',
				description: 'An address, or a latitude and longitude separated by a comma',
				displayOptions: {
					show: {
						operation: ['calculateDistance'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				description:
					'The distance costs $0.001 from your Geloky API wallet. With no road between the two ends, it is a straight line and there is no travel time.',
				displayOptions: {
					show: {
						operation: ['calculateDistance'],
					},
				},
				options: [
					{
						displayName: 'Route',
						name: 'route',
						type: 'options',
						options: [
							{ name: 'Fastest', value: 'fast' },
							{ name: 'Shortest', value: 'short' },
						],
						default: 'fast',
						description: 'Whether to take the quickest route or the shortest one',
					},
					{
						displayName: 'Travel By',
						name: 'vehicle',
						type: 'options',
						options: [
							{ name: 'Car', value: 'auto' },
							{ name: 'Truck', value: 'truck' },
							{ name: 'Walking', value: 'walk' },
						],
						default: 'auto',
					},
					{
						displayName: 'Units',
						name: 'units',
						type: 'options',
						options: [
							{ name: 'Kilometers', value: 'km' },
							{ name: 'Miles', value: 'ml' },
						],
						default: 'ml',
					},
				],
			},

			// Calculate Distance Matrix
			{
				displayName: 'Origins',
				name: 'origins',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				placeholder: 'e.g. 6801 Industrial Rd, Springfield, VA 22151',
				description:
					'Where the trips start: one place per line, or separated by |. Each is an address, or a latitude and longitude separated by a comma. Up to 500 places a call, origins and destinations together.',
				displayOptions: {
					show: {
						operation: ['distanceMatrix'],
					},
				},
			},
			{
				displayName: 'Destinations',
				name: 'destinations',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				placeholder: 'e.g. 38.9044,-77.0643',
				description:
					'Where the trips end, written like the origins. Leave it empty to measure the origins within one list, each to every other.',
				displayOptions: {
					show: {
						operation: ['distanceMatrix'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				description:
					'Each pair by road costs $0.001 (in a straight line, each origin), and each address found $0.001 more, from your Geloky API wallet. Up to 2,500 pairs by road a call.',
				displayOptions: {
					show: {
						operation: ['distanceMatrix'],
					},
				},
				options: [
					{
						displayName: 'Output',
						name: 'output',
						type: 'options',
						options: [
							{ name: 'One Item per Pair', value: 'pairs' },
							{ name: 'One Item with the Grids', value: 'grids' },
						],
						default: 'pairs',
						description:
							'Whether to output an item for each pair, or one item with the distance, time and straight-line grids',
					},
					{
						displayName: 'Travel By',
						name: 'vehicle',
						type: 'options',
						options: [
							{ name: 'Car', value: 'auto' },
							{ name: 'Straight Line', value: 'direct' },
							{ name: 'Walking', value: 'walk' },
						],
						default: 'auto',
					},
					{
						displayName: 'Units',
						name: 'units',
						type: 'options',
						options: [
							{ name: 'Kilometers', value: 'km' },
							{ name: 'Miles', value: 'ml' },
						],
						default: 'ml',
					},
				],
			},

			// Calculate Route
			{
				displayName: 'Stops',
				name: 'stops',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				placeholder: 'e.g. 350 5th Ave, New York, NY',
				description:
					'The stops in the order to visit them, 2 to 25: one per line, or separated by |. Each is an address, or a latitude and longitude separated by a comma.',
				displayOptions: {
					show: {
						operation: ['calculateRoute'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				description:
					'Each leg costs $0.001 from your Geloky API wallet, and each different address $0.001 more. A stop Geloky cannot find costs nothing.',
				displayOptions: {
					show: {
						operation: ['calculateRoute'],
					},
				},
				options: [
					{
						displayName: 'Output',
						name: 'output',
						type: 'options',
						options: [
							{ name: 'One Item for the Route', value: 'route' },
							{ name: 'One Item per Leg', value: 'legs' },
						],
						default: 'route',
						description: 'Whether to output one item with the legs inside, or an item for each leg',
					},
					ROUTE_OPTION,
					{
						displayName: 'Shape',
						name: 'shape',
						type: 'options',
						options: [
							{ name: 'None', value: 'none' },
							{ name: 'GeoJSON', value: 'geojson' },
							{ name: 'Encoded Polyline', value: 'polyline' },
						],
						default: 'none',
						description: 'Whether to add the line the route follows, to draw it on a map',
					},
					{
						displayName: 'Travel By',
						name: 'vehicle',
						type: 'options',
						options: [
							{ name: 'Car', value: 'auto' },
							{ name: 'Straight Line', value: 'direct' },
							{ name: 'Truck', value: 'truck' },
							{ name: 'Walking', value: 'walk' },
						],
						default: 'auto',
					},
					UNITS_OPTION,
				],
			},

			// Find Nearest Location
			{
				displayName: 'Customer',
				name: 'customer',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 120 Franklin St, Brooklyn, NY 11222',
				description:
					'An address, or a latitude and longitude separated by a comma. Geloky looks an address up for $0.001; if it cannot find it, the customer costs nothing.',
				displayOptions: {
					show: {
						operation: ['findNearestLocation'],
					},
				},
			},
			{
				displayName: 'Locations',
				name: 'locations',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				placeholder: 'e.g. 40.6831,-73.976',
				description:
					'Your stores, warehouses or offices, up to 500: one per line, or separated by |, each an address or a latitude and longitude. From an expression, a list of objects with a name and an address, or a name, latitude and longitude, names them. Addresses are looked up on the first item only.',
				displayOptions: {
					show: {
						operation: ['findNearestLocation'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				description:
					'By road, each customer costs $0.003 from your Geloky API wallet (its 3 closest locations, compared by road); in a straight line, $0.001. Each different address costs $0.001 more.',
				displayOptions: {
					show: {
						operation: ['findNearestLocation'],
					},
				},
				options: [
					{
						...ROUTE_OPTION,
						description: 'Whether the quickest location by road wins, or the shortest',
					},
					{
						displayName: 'Travel By',
						name: 'vehicle',
						type: 'options',
						options: [
							{ name: 'Car', value: 'auto' },
							{ name: 'Straight Line', value: 'direct' },
							{ name: 'Walking', value: 'walk' },
						],
						default: 'auto',
					},
					UNITS_OPTION,
				],
			},

			// Look Up ZIP Code, Look Up County, Look Up City (growth plan #25)
			{
				displayName: 'ZIP Code',
				name: 'zipCode',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 60601',
				description:
					'A US ZIP code: 5 digits, ZIP+4, or one that lost its leading zero in a spreadsheet (2138 for 02138). Each ZIP code found costs $0.001 from your Geloky API wallet; one not found costs nothing.',
				displayOptions: {
					show: {
						operation: ['lookUpZipCode'],
					},
				},
			},
			{
				displayName: 'County',
				name: 'county',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. Cook County, IL',
				description:
					"A US county's 5-digit FIPS code, such as 17031, or its name and state, such as Cook County, IL. Each county found costs $0.001 from your Geloky API wallet; one not found costs nothing, and a name several states share, given without its state, comes back with its candidates.",
				displayOptions: {
					show: {
						operation: ['lookUpCounty'],
					},
				},
			},
			{
				displayName: 'City',
				name: 'city',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. Chicago, IL',
				description:
					"A US city's, town's or place's name and state, such as Chicago, IL (with its county when the state has several of that name), its Census place code, such as 1714000, or its USGS ID, such as gnis:428803. Each place found costs $0.001 from your Geloky API wallet; one not found costs nothing.",
				displayOptions: {
					show: {
						operation: ['lookUpCity'],
					},
				},
			},

			// Find ZIP Codes Within Radius
			{
				displayName: 'Place',
				name: 'place',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. 60201',
				description:
					'A US ZIP code, an address, or a latitude and longitude separated by a comma. Each place found costs $0.001 from your Geloky API wallet, and an address $0.001 more; a place not found costs nothing.',
				displayOptions: {
					show: {
						operation: ['findZipCodesWithinRadius'],
					},
				},
			},
			{
				displayName: 'Radius',
				name: 'radius',
				type: 'number',
				typeOptions: { minValue: 0, numberPrecision: 2 },
				required: true,
				default: 10,
				description: 'In the units of the options, miles by default: up to 100 miles (160.9 km)',
				displayOptions: {
					show: {
						operation: ['findZipCodesWithinRadius'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				description:
					'A ZIP code is listed when its centre lies within the radius. Distances are straight lines. US ZIP codes only, Puerto Rico and the territories included.',
				displayOptions: {
					show: {
						operation: ['findZipCodesWithinRadius'],
					},
				},
				options: [
					{
						displayName: 'Only Where People Live',
						name: 'peopleOnly',
						type: 'boolean',
						default: false,
						description:
							'Whether to leave out ZIP codes where nobody lives: PO boxes, single buildings and businesses',
					},
					{
						displayName: 'Output',
						name: 'output',
						type: 'options',
						options: [
							{ name: 'One Item for the Place', value: 'place' },
							{ name: 'One Item per ZIP Code', value: 'zips' },
						],
						default: 'place',
						description:
							'Whether to output one item with the ZIP codes inside, or an item for each ZIP code',
					},
					UNITS_OPTION,
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const state: IDataObject = {};

		// One item after another: about four items a second.
		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;
				const run = OPERATIONS[operation];
				if (!run) {
					throw new NodeOperationError(
						this.getNode(),
						`The operation "${operation}" is not supported`,
						{ itemIndex: i },
					);
				}
				// the distance matrix, a route by legs and ZIP codes by ZIP code answer several items
				const result = await run.call(this, i, state);
				for (const json of Array.isArray(result) ? result : [result]) {
					returnData.push({ json, pairedItem: { item: i } });
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				if (error instanceof NodeApiError) {
					// re-wrapping hands back the error gelokyRequest built, with its message and item
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex: i });
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}

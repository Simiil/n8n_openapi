import {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	INodeListSearchItems,
	INodeListSearchResult,
	ILoadOptionsFunctions,
	NodeConnectionType,
	NodeOperationError,
	ResourceMapperValue,
} from 'n8n-workflow';

import { getOpenAPISpec } from '../OpenAPICache';
import { processParameters, getMappingFields, buildQueryString, buildHeaders } from '../utils';
import { Buffer } from 'buffer';



export class OpenApi implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenAPI',
		name: 'openApi',
		icon: 'file:openAPI.svg',
		group: ['transform'],
		version: 1,
		description: 'OpenAPI API',
		defaults: {
			name: 'OpenAPI',
		},
		inputs: [NodeConnectionType.Main],
		outputs: [NodeConnectionType.Main],
		properties: [
			{
				displayName: 'Request Path',
				name: 'requestPath',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				description: 'The API endpoint path to make the request to',

				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select an endpoint',
						typeOptions: {
							searchListMethod: 'getEndpoints',
							searchable: true,
						},
					},
					{
						displayName: 'By Name',
						name: 'name',
						type: 'string',
						placeholder: '/api/v1/users',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '^\/.*',
									errorMessage: 'Path must start with /',
								},
							},
						],
					},
				],
			},
			{
				displayName: 'Parameters',
				name: 'callParameters',
				type: 'resourceMapper',
				default: {
					mappingMode: 'defineBelow',
					attemptToConvertTypes: true,
					value: null,
				},
				noDataExpression: true,
				typeOptions: {
					loadOptionsDependsOn: ['requestPath.value'],
					resourceMapper: {
						resourceMapperMethod: 'getMappingFields',
						mode: 'add',
						fieldWords: {
							singular: 'parameter',
							plural: 'parameters',
						},

						supportAutoMap: true,
					},
				},
			},
			{
				displayName: 'Return Only Body',
				name: 'returnOnlyBody',
				type: 'boolean',
				default: true,
				description: 'Whether to return only the response body or the full response with status code, headers, etc',
			},
			{
				displayName: 'Continue on Error',
				name: 'continueOnError',
				type: 'boolean',
				default: false,
				description: 'Whether to continue execution when the API returns a non-2xx status code instead of failing the node',
			},
		],
		credentials: [
			{
				name: 'openAPIApi',
				required: true,
				testedBy: 'openAPIApiTest'
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials('openAPIApi');

		for (let i = 0; i < items.length; i++) {
			try {
				const requestPath = this.getNodeParameter('requestPath', i) as { mode: string; value: string };
				const returnOnlyBody = this.getNodeParameter('returnOnlyBody', i, true) as boolean;
				const continueOnError = this.getNodeParameter('continueOnError', i, false) as boolean;

				let endpoint: string;
				let method: string = 'GET';

				// Parse the endpoint based on mode
				if (requestPath.mode === 'list') {
					// Value format: "METHOD:/path"
					const [parsedMethod, parsedPath] = requestPath.value.split(':');
					method = parsedMethod;
					endpoint = parsedPath;
				} else {
					// Direct path input
					endpoint = requestPath.value;
				}

				// Get mapped parameters
				const parameters = this.getNodeParameter('callParameters', i, {}, {extractValue: true}) as ResourceMapperValue;

				// Get OpenAPI spec for parameter processing
				const specUrl = credentials.openAPIurl as string;
				const openApiSpec = await getOpenAPISpec.call(this, specUrl);

				this.logger.info(`parameters: ${JSON.stringify(parameters)}`);

				const { pathParams, queryParams, bodyParams, headerParams, cookieParams } = processParameters(
					parameters,
					openApiSpec,
					endpoint,
					method
				);

				// Replace path parameters in endpoint
				let processedEndpoint = endpoint;
				for (const pathParam of pathParams) {
					processedEndpoint = processedEndpoint.replace(`{${pathParam.name}}`, String(pathParam.value));
				}

				// Build the full URL with query parameters
				const baseUrl = credentials.url as string;
				let fullUrl = `${baseUrl.replace(/\/$/, '')}${processedEndpoint}`;

				if (queryParams.length > 0) {
					this.logger.info(`queryParams: ${JSON.stringify(queryParams)}`);
					const queryString = buildQueryString(queryParams);
					if (queryString) {
						fullUrl += `?${queryString}`;
					}
				}

				// Prepare authentication headers
				const paramHeaders = buildHeaders(headerParams, cookieParams);
				const headers: { [key: string]: string } = {
					'Content-Type': 'application/json',
					...paramHeaders,
				};

				// Add authentication
				const authType = credentials.authenticationType as string;
				if (authType === 'bearer') {
					const prefix = credentials.authHeaderPrefix as string || 'Bearer';
					const token = credentials.token as string;
					headers['Authorization'] = `${prefix} ${token}`;
				} else if (authType === 'basic') {
					const username = credentials.username as string;
					const password = credentials.password as string;
					const auth = Buffer.from(`${username}:${password}`).toString('base64');
					headers['Authorization'] = `Basic ${auth}`;
				}

				// Add additional headers if configured
				const additionalHeaders = credentials.additionalHeaders as any;
				if (additionalHeaders && additionalHeaders.header) {
					for (const header of additionalHeaders.header) {
						if (header.name && header.value) {
							headers[header.name] = header.value;
						}
					}
				}

				// Prepare request options
				const requestOptions: any = {
					method: method as any,
					url: fullUrl,
					headers,
					json: true,
					resolveWithFullResponse: true,
					simple: !continueOnError, // Don't throw on non-2xx when continuing on error
				};

				// Add request body if there are body parameters
				if (Object.keys(bodyParams).length > 0) {
					requestOptions.body = bodyParams;
				}

				this.logger.info(`requestOptions: ${JSON.stringify(requestOptions)}`);

				// Make the HTTP request
				const response = await this.helpers.request(requestOptions);

				// Prepare the response data
				let responseData: INodeExecutionData;

				if (returnOnlyBody) {
					// Return only the response body
					responseData = {
						json: response.body || {},
					};
				} else {
					// Return the full response with metadata
					responseData = {
						json: {
							statusCode: response.statusCode,
							statusMessage: response.statusMessage,
							headers: response.headers,
							body: response.body,
							endpoint,
							method,
							url: fullUrl,
						},
					};
				}

				returnData.push(responseData);

			} catch (error) {
				if (this.continueOnFail()) {
					const returnOnlyBody = this.getNodeParameter('returnOnlyBody', i, true) as boolean;

					if (returnOnlyBody) {
						returnData.push({
							json: {
								error: error.message,
							},
						});
					} else {
						returnData.push({
							json: {
								error: error.message,
								statusCode: error.statusCode || 500,
								endpoint: 'unknown',
								method: 'unknown',
							},
						});
					}
				} else {
					throw new NodeOperationError(this.getNode(), `HTTP request failed: ${error.message}`, {
						itemIndex: i,
					});
				}
			}
		}

		return [returnData];
	}

	methods = {
		resourceMapping: {
			getMappingFields,
		},

		listSearch: {
			async getEndpoints(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const credentials = await this.getCredentials('openAPIApi');


				try {
					// Fetch OpenAPI spec from the configured URL using cache
					const specUrl = credentials.openAPIurl as string;
					const response = await getOpenAPISpec.call(this, specUrl);

					const paths = response.paths || {};
					const items: INodeListSearchItems[] = [];

					// Extract all endpoints from the OpenAPI spec
					for (const [path, methods] of Object.entries(paths)) {
						if (typeof methods === 'object' && methods !== null) {
							for (const [method, operation] of Object.entries(methods as Record<string, any>)) {
								if (method !== 'parameters' && operation && typeof operation === 'object') {
									const summary = operation.summary || '';
									const description = operation.description || '';
									const displayName = summary || `${method.toUpperCase()} ${path}`;

									// Filter based on search term if provided
									if (!filter ||
										path.toLowerCase().includes(filter.toLowerCase()) ||
										method.toLowerCase().includes(filter.toLowerCase()) ||
										summary.toLowerCase().includes(filter.toLowerCase()) ||
										description.toLowerCase().includes(filter.toLowerCase())) {

										items.push({
											name: displayName,
											value: `${method.toUpperCase()}:${path}`,
											description: description,

										});
									}
								}
							}
						}
					}

					// Sort items alphabetically by name
					items.sort((a, b) => a.name.localeCompare(b.name));

					return {
						results: items,
					};
				} catch (error) {
					// Return empty results if spec cannot be fetched
					return {
						results: [
							{
								name: 'Error Loading Endpoints - Check Your OpenAPI Spec URL',
								value: '',
							},
						],
					};
				}
			},
		},
	};


}

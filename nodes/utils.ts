import {
	ResourceMapperField,
	ResourceMapperFields,
	ILoadOptionsFunctions,
	FieldType,
	ResourceMapperValue,
} from 'n8n-workflow';

import { getOpenAPISpec } from './OpenAPICache';

// Helper function to resolve $ref in OpenAPI specifications
export function resolveRef(spec: any, ref: string): any {
	if (!ref || !ref.startsWith('#/')) {
		return null;
	}

	// Parse the reference path (e.g., "#/components/schemas/User" -> ["components", "schemas", "User"])
	const path = ref.substring(2).split('/');
	let current = spec;

	// Navigate through the path to find the referenced object
	for (const segment of path) {
		if (current && typeof current === 'object' && segment in current) {
			current = current[segment];
		} else {
			return null; // Reference not found
		}
	}

	// If the resolved object itself has a $ref, resolve it recursively
	if (current && typeof current === 'object' && current.$ref) {
		return resolveRef(spec, current.$ref);
	}

	return current;
}

// Helper function to resolve any $ref fields in a parameter or schema
export function resolveParameter(spec: any, param: any): any {
	if (!param) return param;

	// If the parameter itself is a reference, resolve it
	if (param.$ref) {
		const resolved = resolveRef(spec, param.$ref);
		if (resolved) {
			// Recursively resolve any nested $refs in the resolved parameter
			return resolveParameter(spec, resolved);
		}
		return param; // Return original if resolution fails
	}

	// If the parameter has a schema with $ref, resolve it
	if (param.schema && param.schema.$ref) {
		const resolvedSchema = resolveRef(spec, param.schema.$ref);
		if (resolvedSchema) {
			return {
				...param,
				schema: resolveSchema(spec, resolvedSchema),
			};
		}
	}

	// If the parameter has a schema, recursively resolve it
	if (param.schema) {
		return {
			...param,
			schema: resolveSchema(spec, param.schema),
		};
	}

	return param;
}

// Helper function to resolve any $ref fields in a schema
export function resolveSchema(spec: any, schema: any): any {
	if (!schema) return schema;

	// If the schema itself is a reference, resolve it
	if (schema.$ref) {
		const resolved = resolveRef(spec, schema.$ref);
		if (resolved) {
			// Recursively resolve any nested $refs in the resolved schema
			return resolveSchema(spec, resolved);
		}
		return schema; // Return original if resolution fails
	}

	// Handle object schemas with properties
	if (schema.type === 'object' && schema.properties) {
		const resolvedProperties: any = {};
		for (const [propName, propSchema] of Object.entries(schema.properties)) {
			resolvedProperties[propName] = resolveSchema(spec, propSchema);
		}
		return {
			...schema,
			properties: resolvedProperties,
		};
	}

	// Handle array schemas with items
	if (schema.type === 'array' && schema.items) {
		return {
			...schema,
			items: resolveSchema(spec, schema.items),
		};
	}

	// Handle allOf, oneOf, anyOf
	if (schema.allOf) {
		return {
			...schema,
			allOf: schema.allOf.map((subSchema: any) => resolveSchema(spec, subSchema)),
		};
	}

	if (schema.oneOf) {
		return {
			...schema,
			oneOf: schema.oneOf.map((subSchema: any) => resolveSchema(spec, subSchema)),
		};
	}

	if (schema.anyOf) {
		return {
			...schema,
			anyOf: schema.anyOf.map((subSchema: any) => resolveSchema(spec, subSchema)),
		};
	}

	return schema;
}

// Interface for processed parameter information
export interface ProcessedParameter {
	name: string;
	value: any;
	location: 'path' | 'query' | 'header' | 'cookie' | 'body';
	type: string;
	explode: boolean;
	style: string;
	required: boolean;
	allowEmptyValue?: boolean;
}

// Helper function for processing parameters
export function processParameters(parameters: ResourceMapperValue, openApiSpec?: any, endpoint?: string, method?: string): {
	pathParams: ProcessedParameter[];
	queryParams: ProcessedParameter[];
	bodyParams: Record<string, any>;
	headerParams: ProcessedParameter[];
	cookieParams: ProcessedParameter[];
} {
	const pathParams: ProcessedParameter[] = [];
	const queryParams: ProcessedParameter[] = [];
	const bodyParams: Record<string, any> = {};
	const headerParams: ProcessedParameter[] = [];
	const cookieParams: ProcessedParameter[] = [];

	if (!parameters || !parameters.value) {
		return { pathParams, queryParams, bodyParams, headerParams, cookieParams };
	}

	// Get parameter definitions from OpenAPI spec
	let parameterDefinitions: Record<string, any> = {};
	if (openApiSpec && endpoint && method) {
		const pathSpec = openApiSpec.paths?.[endpoint]?.[method.toLowerCase()];
		if (pathSpec?.parameters) {
			for (const param of pathSpec.parameters) {
				const resolvedParam = param.$ref ? resolveRef(openApiSpec, param.$ref) : param;
				if (resolvedParam?.name) {
					parameterDefinitions[`${resolvedParam.in}_${resolvedParam.name}`] = resolvedParam;
				}
			}
		}
		// Also check global path parameters
		if (openApiSpec.paths?.[endpoint]?.parameters) {
			for (const param of openApiSpec.paths[endpoint].parameters) {
				const resolvedParam = param.$ref ? resolveRef(openApiSpec, param.$ref) : param;
				if (resolvedParam?.name) {
					parameterDefinitions[`${resolvedParam.in}_${resolvedParam.name}`] = resolvedParam;
				}
			}
		}
	}

	// Process mapped parameters
	for (const [key, value] of Object.entries(parameters.value)) {
		if (value === undefined || value === null || value === '') {
			continue;
		}

		const [location, ...nameParts] = key.split('_');
		const paramName = nameParts.join('_');
		const paramDef = parameterDefinitions[key];

		// Create processed parameter with metadata
		const processedParam: ProcessedParameter = {
			name: paramName,
			value,
			location: location as ProcessedParameter['location'],
			type: paramDef?.schema?.type || (Array.isArray(value) ? 'array' : typeof value),
			explode: paramDef?.explode ?? true, // Default to true for query params as per OpenAPI spec
			style: paramDef?.style || getDefaultStyle(location as ProcessedParameter['location']),
			required: paramDef?.required || false,
			allowEmptyValue: paramDef?.allowEmptyValue || false,
		};

		switch (location) {
			case 'path':
				pathParams.push(processedParam);
				break;
			case 'query':
				queryParams.push(processedParam);
				break;
			case 'body':
				// Handle nested body parameters
				if (paramName.includes('.')) {
					setNestedProperty(bodyParams, paramName, value);
				} else {
					bodyParams[paramName] = value;
				}
				break;
			case 'header':
				headerParams.push(processedParam);
				break;
			case 'cookie':
				cookieParams.push(processedParam);
				break;
		}
	}

	return { pathParams, queryParams, bodyParams, headerParams, cookieParams };
}

// Helper function to get default style based on parameter location
function getDefaultStyle(location: string): string {
	switch (location) {
		case 'path':
			return 'simple';
		case 'query':
			return 'form';
		case 'header':
			return 'simple';
		case 'cookie':
			return 'form';
		default:
			return 'simple';
	}
}

// Helper function to serialize a parameter based on OpenAPI spec
export function serializeParameter(param: ProcessedParameter): string | string[] {
	const { value, explode, style } = param;

	// Handle non-array values
	if (!Array.isArray(value)) {
		return String(value);
	}

	// Handle array values based on style and explode
	switch (style) {
		case 'form':
			if (explode) {
				// Return array to be handled by caller (repeat parameter name)
				return value.map(String);
			} else {
				// Comma-separated values
				return value.join(',');
			}
		case 'spaceDelimited':
			return value.join(' ');
		case 'pipeDelimited':
			return value.join('|');
		case 'simple':
			return value.join(',');
		default:
			// Default to comma-separated
			return value.join(',');
	}
}

// Helper function to build query string from processed parameters
export function buildQueryString(queryParams: ProcessedParameter[]): string {
	const queryPairs: string[] = [];

	for (const param of queryParams) {
		const serialized = serializeParameter(param);

		if (Array.isArray(serialized)) {
			// Exploded array - repeat parameter name for each value
			for (const value of serialized) {
				queryPairs.push(`${encodeURIComponent(param.name)}=${encodeURIComponent(value)}`);
			}
		} else {
			// Single value or non-exploded array
			queryPairs.push(`${encodeURIComponent(param.name)}=${encodeURIComponent(serialized)}`);
		}
	}

	return queryPairs.join('&');
}

// Helper function to build headers from processed parameters
export function buildHeaders(headerParams: ProcessedParameter[], cookieParams: ProcessedParameter[]): Record<string, string> {
	const headers: Record<string, string> = {};

	// Process header parameters
	for (const param of headerParams) {
		const serialized = serializeParameter(param);
		if (Array.isArray(serialized)) {
			// For headers, join exploded arrays with comma and space
			headers[param.name] = serialized.join(', ');
		} else {
			headers[param.name] = serialized;
		}
	}

	// Process cookie parameters
	if (cookieParams.length > 0) {
		const cookiePairs: string[] = [];
		for (const param of cookieParams) {
			const serialized = serializeParameter(param);
			if (Array.isArray(serialized)) {
				cookiePairs.push(`${param.name}=${serialized.join(',')}`);
			} else {
				cookiePairs.push(`${param.name}=${serialized}`);
			}
		}
		headers['Cookie'] = cookiePairs.join('; ');
	}

	return headers;
}

export function setNestedProperty(obj: any, path: string, value: any): void {
	const keys = path.split('.');
	let current = obj;

	for (let i = 0; i < keys.length - 1; i++) {
		const key = keys[i];
		if (!(key in current) || typeof current[key] !== 'object') {
			current[key] = {};
		}
		current = current[key];
	}

	current[keys[keys.length - 1]] = value;
}

export function createParameterField(param: any, location: string, spec?: any): ResourceMapperField {
	// Resolve the parameter if it contains $ref
	const resolvedParam = spec ? resolveParameter(spec, param) : param;
	const fieldType = getFieldTypeFromSchema(resolvedParam.schema || { type: resolvedParam.type || 'string' });

	return {
		id: `${location}_${resolvedParam.name}`,
		displayName: `${resolvedParam.name} (${location})`,
		required: resolvedParam.required || false,
		defaultMatch: false,
		display: true,
		type: fieldType,
		canBeUsedToMatch: false,
	};
}

export function addSchemaFields(fields: ResourceMapperField[], schema: any, location: string, prefix: string = '', spec?: any): void {
	if (!schema) return;

	// Resolve the schema if it contains $ref
	const resolvedSchema = spec ? resolveSchema(spec, schema) : schema;

	// Handle object schemas
	if (resolvedSchema.type === 'object' && resolvedSchema.properties) {
		for (const [propName, propSchema] of Object.entries(resolvedSchema.properties as any)) {
			const fieldName = prefix ? `${prefix}.${propName}` : propName;
			const fieldType = getFieldTypeFromSchema(propSchema);

			fields.push({
				id: `${location}_${fieldName}`,
				displayName: `${fieldName} (${location})`,
				required: resolvedSchema.required?.includes(propName) || false,
				defaultMatch: false,
				display: true,
				type: fieldType,
				canBeUsedToMatch: false,
			});

			// Recursively handle nested objects
			if ((propSchema as any).type === 'object' && (propSchema as any).properties) {
				addSchemaFields(fields, propSchema, location, fieldName, spec);
			}
		}
	}
	// Handle array schemas
	else if (resolvedSchema.type === 'array' && resolvedSchema.items) {
		const fieldName = prefix || 'items';
		fields.push({
			id: `${location}_${fieldName}`,
			displayName: `${fieldName} (${location} array)`,
			required: false,
			defaultMatch: false,
			display: true,
			type: 'array',
			canBeUsedToMatch: false,
		});

		// If array items are objects, add their fields too
		if (resolvedSchema.items.type === 'object' && resolvedSchema.items.properties) {
			addSchemaFields(fields, resolvedSchema.items, location, fieldName, spec);
		}
	}
	// Handle allOf, oneOf, anyOf schemas
	else if (resolvedSchema.allOf || resolvedSchema.oneOf || resolvedSchema.anyOf) {
		const schemaTypes = resolvedSchema.allOf || resolvedSchema.oneOf || resolvedSchema.anyOf;
		for (let i = 0; i < schemaTypes.length; i++) {
			const subSchema = schemaTypes[i];
			const subPrefix = prefix ? `${prefix}.option${i}` : `option${i}`;
			addSchemaFields(fields, subSchema, location, subPrefix, spec);
		}
	}
	// Handle primitive schemas at root level
	else if (!prefix) {
		const fieldType = getFieldTypeFromSchema(resolvedSchema);
		fields.push({
			id: `${location}_value`,
			displayName: `Value (${location})`,
			required: false,
			defaultMatch: false,
			display: true,
			type: fieldType,
			canBeUsedToMatch: false,
		});
	}
}

export function getFieldTypeFromSchema(schema: any): FieldType {
	if (!schema) return 'string';

	switch (schema.type) {
		case 'integer':
		case 'number':
			return 'number';
		case 'boolean':
			return 'boolean';
		case 'array':
			return 'array';
		case 'object':
			return 'object';
		default:
			return 'string';
	}
}

export async function getMappingFields(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const requestPath = this.getCurrentNodeParameter('requestPath') as { mode: string; value: string };

	if (!requestPath?.value || requestPath.mode !== 'list') {
		return { fields: [] };
	}

	try {
		const credentials = await this.getCredentials('openAPIApi');
		const specUrl = credentials.openAPIurl as string;
		const openApiSpec = await getOpenAPISpec.call(this, specUrl);

		// Parse method and path from the selected endpoint
		const [method, path] = requestPath.value.split(':');
		const pathSpec = openApiSpec.paths?.[path]?.[method.toLowerCase()];

		if (!pathSpec) {
			return { fields: [] };
		}

		const fields: ResourceMapperField[] = [];

		// Handle parameters
		if (pathSpec.parameters) {
			for (const param of pathSpec.parameters) {
				// Resolve the parameter first to get the 'in' property
				const resolvedParam = param.$ref ? resolveRef(openApiSpec, param.$ref) : param;
				const location = resolvedParam?.in || 'query'; // 'path', 'query', 'header', 'cookie'
				fields.push(createParameterField(param, location, openApiSpec));
			}
		}

		// Handle global path parameters
		if (openApiSpec.paths?.[path]?.parameters) {
			for (const param of openApiSpec.paths[path].parameters) {
				// Resolve the parameter first to get the 'in' property
				const resolvedParam = param.$ref ? resolveRef(openApiSpec, param.$ref) : param;
				const location = resolvedParam?.in || 'query';
				fields.push(createParameterField(param, location, openApiSpec));
			}
		}

		// Handle request body (for POST, PUT, PATCH)
		if (pathSpec.requestBody && ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
			// Resolve requestBody if it's a reference
			const resolvedRequestBody = pathSpec.requestBody.$ref
				? resolveRef(openApiSpec, pathSpec.requestBody.$ref)
				: pathSpec.requestBody;

			const content = resolvedRequestBody?.content;
			if (content?.['application/json']?.schema) {
				const schema = content['application/json'].schema;
				addSchemaFields(fields, schema, 'body', '', openApiSpec);
			}
		}

		return { fields };

	} catch (error) {
		return { fields: [] };
	}
}

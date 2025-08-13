import {
	ICredentialDataDecryptedObject,
	ICredentialType,
	IDataObject,
	IHttpRequestHelper,
	INodeProperties,
} from 'n8n-workflow';

export class OpenAPIApi implements ICredentialType {
	name = 'openAPIApi';
	displayName = 'OpenAPI API';
	documentationUrl = 'https://your-docs-url';
	properties: INodeProperties[] = [
		{
			displayName: 'OpenAPI URL',
			name: 'openAPIurl',
			type: 'string',
			default: '',
			validateType: 'url',
		},
		{
			displayName: 'Base URL',
			name: 'url',
			type: 'string',
			default: '',
			description: 'Override the default base URL for the API',
		},
		{
			displayName: 'Authentication Type',
			name: 'authenticationType',
			type: 'options',
			options: [
				{
					name: 'Bearer Auth',
					value: 'bearer',
				},
				{
					name: 'Basic Auth',
					value: 'basic',
				},
			],
			default: 'bearer',
		},
		{
			displayName: 'Authorization Header Prefix',
			name: 'authHeaderPrefix',
			type: 'string',
			default: 'Bearer',
			placeholder: 'Bearer',
			description: 'The prefix to use in the Authorization header (e.g., "Bearer", "Token", "ApiKey")',
			displayOptions: {
				show: {
					authenticationType: ['bearer'],
				},
			},
		},
		{
			displayName: 'Token',
			name: 'token',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			displayOptions: {
				show: {
					authenticationType: ['bearer'],
				},
			},
		},
		{
			displayName: 'Username',
			name: 'username',
			type: 'string',
			default: '',
			displayOptions: {
				show: {
					authenticationType: ['basic'],
				},
			},
		},
		{
			displayName: 'Password',
			name: 'password',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			displayOptions: {
				show: {
					authenticationType: ['basic'],
				},
			},
		},
		{
			displayName: 'Additional Headers',
			name: 'additionalHeaders',
			type: 'fixedCollection',
			default: {},
			placeholder: 'Add Header',
			typeOptions: {
				multipleValues: true,
			},
			options: [
				{
					displayName: 'Header',
					name: 'header',
					values: [
						{
							displayName: 'Name',
							name: 'name',
							type: 'string',
							default: '',
							placeholder: 'X-Custom-Header',
						},
						{
							displayName: 'Value',
							name: 'value',
							type: 'string',
							default: '',
							placeholder: 'header-value',
						},
					],
				},
			],
		},
	];

	async preAuthentication(this: IHttpRequestHelper, credentials: ICredentialDataDecryptedObject): Promise<IDataObject> {

		return await this.helpers.httpRequest({
			method: 'GET',
			url: credentials.openAPIurl as string,
		}).then((response) => {

			return response.json();
		}).catch((error) => {
			throw new Error(`Failed to authenticate: ${error.message}`);
		});
	}

}

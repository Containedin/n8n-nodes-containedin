import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class ContainedInApi implements ICredentialType {
	name = 'containedInApi';

	displayName = 'ContainedIn API';

	icon: Icon = {
		light: 'file:../icons/containedin.svg',
		dark: 'file:../icons/containedin.dark.svg',
	};

	documentationUrl = 'https://github.com/Containedin/n8n-nodes-containedin#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Create one at <a href="https://containedin.com/account#keys" target="_blank">containedin.com/account</a>',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// The address is fixed on purpose: a key is only ever sent to ContainedIn.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.containedin.com',
			url: '/v1/_environments',
			method: 'GET',
		},
	};
}

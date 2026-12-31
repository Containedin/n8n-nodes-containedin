import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';

const on = (resource: string, ...operation: string[]) => ({
	show: { resource: [resource], operation },
});

const operations = (
	resource: string,
	first: string,
	options: INodePropertyOptions[],
): INodeProperties => ({
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: { show: { resource: [resource] } },
	options,
	default: first,
});

const sandboxId = (displayOptions: INodeProperties['displayOptions']): INodeProperties => ({
	displayName: 'Sandbox ID',
	name: 'sandboxId',
	type: 'string',
	required: true,
	default: '',
	placeholder: 'e.g. {{ $json.sandboxId }}',
	description: 'The sandboxId that Create returned',
	displayOptions,
});

const envVars = (description: string): INodeProperties => ({
	displayName: 'Environment Variables',
	name: 'envVars',
	type: 'fixedCollection',
	typeOptions: { multipleValues: true },
	placeholder: 'Add Variable',
	default: {},
	description,
	options: [
		{
			displayName: 'Variable',
			name: 'variable',
			values: [
				{ displayName: 'Name', name: 'name', type: 'string', default: '' },
				{ displayName: 'Value', name: 'value', type: 'string', default: '' },
			],
		},
	],
});

const DATA_HINT =
	'The safe way to hand data from earlier nodes to a command: write "$NAME" in the command instead of pasting the value into it. Not for secrets: values are stored in the workflow.';

export const properties: INodeProperties[] = [
	{
		displayName: 'Resource',
		name: 'resource',
		type: 'options',
		noDataExpression: true,
		options: [
			{ name: 'Command', value: 'command' },
			{ name: 'File', value: 'file' },
			{ name: 'Sandbox', value: 'sandbox' },
			{ name: 'Snapshot', value: 'snapshot' },
		],
		default: 'command',
	},
	operations('command', 'runOnce', [
		{
			name: 'Run in a New Sandbox',
			value: 'runOnce',
			action: 'Run a command in a new sandbox',
			description: 'Start a sandbox, run a command in it, return the result and end the sandbox',
		},
		{
			name: 'Run in an Existing Sandbox',
			value: 'run',
			action: 'Run a command in an existing sandbox',
			description: 'Run a command in a sandbox that an earlier step created',
		},
	]),
	operations('file', 'read', [
		{
			name: 'Read',
			value: 'read',
			action: 'Read a file',
			description: 'Read a file from a sandbox',
		},
		{
			name: 'Write',
			value: 'write',
			action: 'Write a file',
			description: 'Write a file into a sandbox',
		},
	]),
	operations('sandbox', 'create', [
		{
			name: 'Create',
			value: 'create',
			action: 'Create a sandbox',
			description: 'Start a sandbox that later steps use',
		},
		{
			name: 'End',
			value: 'end',
			action: 'End a sandbox',
			description: 'Delete a sandbox and everything in it',
		},
		{
			name: 'Get',
			value: 'get',
			action: 'Get a sandbox',
			description: 'Get the state of a sandbox',
		},
		{
			name: 'Get Many',
			value: 'getMany',
			action: 'Get many sandboxes',
			description: 'Get the sandboxes of your account',
		},
		{
			name: 'Get Public URL',
			value: 'getUrl',
			action: 'Get the public URL of a port',
			description: 'Get the public web address of a port in a sandbox',
		},
	]),
	operations('snapshot', 'create', [
		{
			name: 'Create',
			value: 'create',
			action: 'Create a snapshot',
			description: 'Save a running sandbox, to start copies of it later',
		},
		{
			name: 'Delete',
			value: 'delete',
			action: 'Delete a snapshot',
			description: 'Delete a snapshot',
		},
		{
			name: 'Get Many',
			value: 'getMany',
			action: 'Get many snapshots',
			description: 'Get the snapshots of your account',
		},
	]),

	// ---- which sandbox or snapshot
	sandboxId(on('command', 'run')),
	sandboxId(on('file', 'read', 'write')),
	sandboxId(on('sandbox', 'end', 'get', 'getUrl')),
	sandboxId(on('snapshot', 'create')),
	{
		displayName: 'Snapshot ID',
		name: 'snapshotId',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'e.g. snap-0123456789abcdef0123',
		displayOptions: on('snapshot', 'delete'),
	},

	// ---- a new sandbox
	{
		displayName: 'Start From Name or ID',
		name: 'startFrom',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getEnvironments' },
		required: true,
		default: 'ubuntu:26.04',
		description:
			'An environment or one of your snapshots. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		displayOptions: {
			show: { resource: ['command', 'sandbox'], operation: ['runOnce', 'create'] },
		},
	},

	// ---- command
	{
		displayName: 'Command',
		name: 'command',
		type: 'string',
		typeOptions: { rows: 4 },
		required: true,
		default: '',
		placeholder: 'e.g. python3 -c "print(1 + 1)"',
		description:
			'The shell command or script to run. Put data from earlier nodes in environment variables (under Options), not in the command itself.',
		displayOptions: on('command', 'runOnce', 'run'),
	},
	{
		displayName: 'Time Limit (Minutes)',
		name: 'commandMinutes',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 55 },
		default: 10,
		description: 'The command is stopped after this long',
		displayOptions: on('command', 'runOnce', 'run'),
	},
	{
		displayName: 'Lifetime (Minutes)',
		name: 'lifetimeMinutes',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 43200 },
		default: 30,
		description:
			'The sandbox is deleted after this long, even if the workflow never reaches its End step',
		displayOptions: on('sandbox', 'create'),
	},

	// ---- file
	{
		displayName: 'Path',
		name: 'path',
		type: 'string',
		required: true,
		default: '',
		placeholder: 'e.g. /root/report.csv',
		description: 'The full path in the sandbox. Missing folders are created on write.',
		displayOptions: on('file', 'read', 'write'),
	},
	{
		displayName: 'Binary File',
		name: 'binary',
		type: 'boolean',
		default: false,
		description: 'Whether to work with an n8n file instead of text',
		displayOptions: on('file', 'read', 'write'),
	},
	{
		displayName: 'Content',
		name: 'content',
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		description: 'The text to write',
		displayOptions: { show: { resource: ['file'], operation: ['write'], binary: [false] } },
	},
	{
		displayName: 'Input Binary Field',
		name: 'binaryField',
		type: 'string',
		required: true,
		default: 'data',
		hint: 'The name of the input field with the file to write',
		displayOptions: { show: { resource: ['file'], operation: ['write'], binary: [true] } },
	},
	{
		displayName: 'Put Output File in Field',
		name: 'outputField',
		type: 'string',
		required: true,
		default: 'data',
		hint: 'The name of the output field to put the file in',
		displayOptions: { show: { resource: ['file'], operation: ['read'], binary: [true] } },
	},

	// ---- public URL
	{
		displayName: 'Port',
		name: 'port',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 65535 },
		required: true,
		default: 3000,
		description:
			'The port a server in the sandbox listens on (at 0.0.0.0). Anyone with the address can open it.',
		displayOptions: on('sandbox', 'getUrl'),
	},

	// ---- lists
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		displayOptions: { show: { resource: ['sandbox', 'snapshot'], operation: ['getMany'] } },
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
		displayOptions: {
			show: { resource: ['sandbox', 'snapshot'], operation: ['getMany'], returnAll: [false] },
		},
	},
	{
		displayName: 'Name',
		name: 'snapshotName',
		type: 'string',
		default: '',
		placeholder: 'e.g. dependencies installed',
		description: 'A label for the snapshot',
		displayOptions: on('snapshot', 'create'),
	},

	// ---- options
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: {
			show: { resource: ['command', 'sandbox'], operation: ['runOnce', 'run', 'create'] },
		},
		options: [
			envVars(DATA_HINT),
			{
				displayName: 'Internet Access',
				name: 'internet',
				type: 'options',
				displayOptions: { hide: { '/operation': ['run'] } },
				options: [
					{ name: 'Off', value: 'off', description: 'Nothing gets out' },
					{ name: 'On', value: 'on', description: 'The sandbox can reach the internet' },
					{
						name: 'Package Registries and GitHub Only',
						value: 'packages,github',
						description: 'Enough to install dependencies and clone from GitHub',
					},
					{
						name: 'Package Registries Only',
						value: 'packages',
						description: 'The apt, Python, Node, Rust and Go registries',
					},
				],
				default: 'on',
			},
			{
				displayName: 'Secret Names',
				name: 'storedNames',
				type: 'string',
				displayOptions: { hide: { '/operation': ['run'] } },
				default: '',
				placeholder: 'e.g. anthropic-main',
				description:
					'Secrets stored in your ContainedIn account, by name, separated by commas. The sandbox can use them but never read them, and the workflow holds only the name. The sandbox then reaches only the providers of those secrets and the package registries. Early access: your account must have it.',
			},
			{
				displayName: 'Size',
				name: 'size',
				type: 'options',
				displayOptions: { hide: { '/operation': ['run'] } },
				options: [
					{ name: 'Account Default', value: '' },
					{ name: 'Extra Large', value: 'xlarge' },
					{ name: 'Large', value: 'large' },
					{ name: 'Medium', value: 'medium' },
					{ name: 'Small', value: 'small' },
				],
				default: '',
				description:
					'Which sizes you can use depends on your account. A snapshot keeps its own size.',
			},
			{
				displayName: 'Working Directory',
				name: 'cwd',
				type: 'string',
				displayOptions: { show: { '/resource': ['command'] } },
				default: '',
				placeholder: 'e.g. /root/project',
				description: 'The folder to run the command in. It must exist.',
			},
		],
	},
];

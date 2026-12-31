import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type ILoadOptionsFunctions,
	type INodeExecutionData,
	type INodePropertyOptions,
	type INodeType,
	type INodeTypeDescription,
	type JsonObject,
} from 'n8n-workflow';

import {
	api,
	checkId,
	createSandbox,
	endQuietly,
	list,
	readFile,
	runCommand,
	writeFile,
} from './api';
import { properties } from './properties';

interface Options {
	envVars?: { variable?: Array<{ name: string; value: string }> };
	internet?: string;
	storedNames?: string;
	size?: string;
	cwd?: string;
}

function envs(ctx: IExecuteFunctions, options: Options): IDataObject | undefined {
	const variables = options.envVars?.variable ?? [];
	if (variables.length === 0) return undefined;
	const result: IDataObject = {};
	for (const { name, value } of variables) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
			throw new NodeOperationError(
				ctx.getNode(),
				'An environment variable name may hold only letters, digits and _, and not start with a digit',
			);
		}
		result[name] = String(value ?? '');
	}
	return result;
}

function minutes(ctx: IExecuteFunctions, name: string, index: number, max: number): number {
	const value = Number(ctx.getNodeParameter(name, index));
	if (!(value > 0 && value <= max)) {
		throw new NodeOperationError(ctx.getNode(), `The time must be between 1 and ${max} minutes`);
	}
	return Math.ceil(value * 60);
}

function createBody(
	ctx: IExecuteFunctions,
	index: number,
	options: Options,
	seconds: number,
): IDataObject {
	const from = String(ctx.getNodeParameter('startFrom', index)).trim();
	const snapshot = from.startsWith('snap-');
	const extensions: IDataObject = {};
	if (options.internet && options.internet !== 'on') {
		extensions['contained.egress'] = options.internet;
	}
	if (options.storedNames?.trim()) {
		extensions['contained.secrets'] = options.storedNames.trim();
	}
	return {
		...(snapshot ? { snapshotId: from } : { image: { uri: from } }),
		...(options.size && !snapshot && { tier: options.size }),
		timeout: seconds,
		metadata: { source: 'n8n' },
		extensions,
	};
}

function sandboxOut(sandbox: JsonObject): IDataObject {
	const { id, ...rest } = sandbox;
	return { sandboxId: id, ...rest } as IDataObject;
}

async function runItem(ctx: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	const resource = ctx.getNodeParameter('resource', i) as string;
	const operation = ctx.getNodeParameter('operation', i) as string;
	const sandboxId = () => checkId(ctx, ctx.getNodeParameter('sandboxId', i), 'The sandbox ID');
	const one = (json: IDataObject): INodeExecutionData[] => [{ json }];

	switch (`${resource}.${operation}`) {
		case 'command.runOnce': {
			const options = ctx.getNodeParameter('options', i, {}) as Options;
			const command = ctx.getNodeParameter('command', i) as string;
			const seconds = minutes(ctx, 'commandMinutes', i, 55);
			const variables = envs(ctx, options);
			// Five minutes more than the command may take: if n8n itself dies, this ends the sandbox.
			const body = createBody(ctx, i, options, seconds + 300);
			(body.extensions as IDataObject)['contained.previews'] = 'off';
			const id = String((await createSandbox(ctx, body)).id);
			let result: IDataObject;
			let sandboxEnded = false;
			try {
				result = await runCommand(ctx, id, command, { cwd: options.cwd, envs: variables, seconds });
			} finally {
				sandboxEnded = await endQuietly(ctx, id);
			}
			return one({ ...result, sandboxId: id, sandboxEnded });
		}
		case 'command.run': {
			const options = ctx.getNodeParameter('options', i, {}) as Options;
			const id = sandboxId();
			const result = await runCommand(ctx, id, ctx.getNodeParameter('command', i) as string, {
				cwd: options.cwd,
				envs: envs(ctx, options),
				seconds: minutes(ctx, 'commandMinutes', i, 55),
			});
			return one({ ...result, sandboxId: id });
		}
		case 'file.read': {
			const id = sandboxId();
			const path = ctx.getNodeParameter('path', i) as string;
			const content = await readFile(ctx, id, path);
			const json = { sandboxId: id, path, size: content.length };
			if (!ctx.getNodeParameter('binary', i)) {
				return one({ ...json, content: content.toString('utf8') });
			}
			const field = ctx.getNodeParameter('outputField', i) as string;
			const name = path.split('/').pop() || 'file';
			return [{ json, binary: { [field]: await ctx.helpers.prepareBinaryData(content, name) } }];
		}
		case 'file.write': {
			const id = sandboxId();
			const path = ctx.getNodeParameter('path', i) as string;
			const content = ctx.getNodeParameter('binary', i)
				? await ctx.helpers.getBinaryDataBuffer(i, ctx.getNodeParameter('binaryField', i) as string)
				: Buffer.from(String(ctx.getNodeParameter('content', i)), 'utf8');
			await writeFile(ctx, id, path, content);
			return one({ sandboxId: id, path, size: content.length });
		}
		case 'sandbox.create': {
			const options = ctx.getNodeParameter('options', i, {}) as Options;
			const seconds = minutes(ctx, 'lifetimeMinutes', i, 43200);
			const body = createBody(ctx, i, options, seconds);
			const variables = envs(ctx, options);
			if (variables) body.env = variables;
			return one(sandboxOut(await createSandbox(ctx, body)));
		}
		case 'sandbox.end': {
			const id = sandboxId();
			await api(ctx, 'DELETE', `/v1/sandboxes/${id}`);
			return one({ sandboxId: id, ended: true });
		}
		case 'sandbox.get':
			return one(sandboxOut(await api(ctx, 'GET', `/v1/sandboxes/${sandboxId()}`)));
		case 'sandbox.getUrl': {
			const id = sandboxId();
			const port = Number(ctx.getNodeParameter('port', i));
			if (!Number.isInteger(port) || port < 1 || port > 65535) {
				throw new NodeOperationError(ctx.getNode(), 'The port must be between 1 and 65535');
			}
			const { endpoint } = await api(ctx, 'GET', `/v1/sandboxes/${id}/endpoints/${port}`);
			return one({ sandboxId: id, port, url: `https://${String(endpoint)}` });
		}
		case 'snapshot.create': {
			const id = sandboxId();
			const name = (ctx.getNodeParameter('snapshotName', i) as string).trim();
			const made = await api(ctx, 'POST', `/v1/sandboxes/${id}/snapshots`, name ? { name } : {});
			const { id: snapshotId, ...rest } = made;
			return one({ snapshotId, ...rest } as IDataObject);
		}
		case 'snapshot.delete': {
			const id = checkId(ctx, ctx.getNodeParameter('snapshotId', i), 'The snapshot ID');
			await api(ctx, 'DELETE', `/v1/snapshots/${id}`);
			return one({ snapshotId: id, deleted: true });
		}
		case 'sandbox.getMany':
		case 'snapshot.getMany': {
			const limit = ctx.getNodeParameter('returnAll', i)
				? undefined
				: (ctx.getNodeParameter('limit', i) as number);
			const items = await list(
				ctx,
				`/v1/${resource === 'sandbox' ? 'sandboxes' : 'snapshots'}`,
				limit,
			);
			return items.map((item) => {
				const { id, ...rest } = item;
				return { json: { [`${resource}Id`]: id, ...rest } as IDataObject };
			});
		}
		default:
			throw new NodeOperationError(ctx.getNode(), `Unknown operation: ${resource} ${operation}`);
	}
}

export class ContainedIn implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'ContainedIn',
		name: 'containedIn',
		icon: {
			light: 'file:../../icons/containedin.svg',
			dark: 'file:../../icons/containedin.dark.svg',
		},
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Run commands, scripts and agents in disposable sandboxes',
		defaults: { name: 'ContainedIn' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'containedInApi', required: true }],
		properties,
	};

	methods = {
		loadOptions: {
			async getEnvironments(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const { environments } = await api(this, 'GET', '/v1/_environments');
				const snapshots = await list(this, '/v1/snapshots');
				return [
					...((environments ?? []) as JsonObject[])
						.filter((e) => e.available !== false && e.kind !== 'snapshot')
						.map((e) => ({
							name: String(e.name),
							value: String(e.name),
							description: String(e.description ?? ''),
						})),
					...snapshots
						.filter((s) => ((s.status ?? {}) as JsonObject).state === 'Ready')
						.map((s) => ({
							name: `Snapshot: ${String(s.name || s.id)}`,
							value: String(s.id),
							description: `Made ${String(s.createdAt ?? '')}`,
						})),
				];
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const returnData: INodeExecutionData[] = [];
		const count = this.getInputData().length;
		for (let i = 0; i < count; i++) {
			try {
				const produced = await runItem(this, i);
				returnData.push(...produced.map((item) => ({ ...item, pairedItem: { item: i } })));
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				if (error instanceof NodeOperationError) error.context.itemIndex = i;
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [returnData];
	}
}

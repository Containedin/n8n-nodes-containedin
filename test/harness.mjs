// Runs the built node with n8n's part played by a small stand-in. `fetcher(request)` answers
// each HTTP request; live() sends it to the real API instead.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const { ContainedIn } = require('../dist/nodes/ContainedIn/ContainedIn.node.js');
const { NodeHelpers } = require('n8n-workflow');
export const KEY = 'test-key-value';

export function live(key) {
	return async (o) => {
		const url = new URL(o.url);
		for (const [k, v] of Object.entries(o.qs ?? {})) url.searchParams.set(k, v);
		const headers = { ...o.headers };
		if (headers.Authorization) headers.Authorization = `Bearer ${key}`;
		const r = await fetch(url, {
			method: o.method,
			headers,
			body: o.body,
			redirect: 'manual',
			signal: o.abortSignal,
		});
		const raw = Buffer.from(await r.arrayBuffer());
		return {
			statusCode: r.status,
			headers: Object.fromEntries(r.headers),
			body: o.encoding === 'arraybuffer' ? raw : raw.toString('utf8'),
		};
	};
}

export async function run(
	fetcher,
	params,
	{ items = 1, continueOnFail = false, signal, binary } = {},
) {
	const requests = [];
	const answer = async (o) => {
		requests.push(o);
		return await fetcher(o);
	};
	const defaults = {
		options: {},
		commandMinutes: 1,
		lifetimeMinutes: 5,
		startFrom: 'ubuntu:26.04',
		binary: false,
	};
	// n8n gives a node only the parameters its own display rules show for the operation.
	const { description } = new ContainedIn();
	const node = { typeVersion: 1 };
	const shown = (name) =>
		description.properties.some(
			(p) =>
				p.name === name &&
				NodeHelpers.displayParameter(
					{ binary: false, returnAll: false, ...params },
					p,
					node,
					description,
				),
		);
	const ctx = {
		getInputData: () => Array.from({ length: items }, () => ({ json: {} })),
		getNodeParameter: (name, i, fallback) => {
			if (!shown(name)) throw new Error(`Could not get parameter "${name}"`);
			const v = { ...defaults, ...params }[name];
			return (typeof v === 'function' ? v(i) : v) ?? fallback;
		},
		getNode: () => ({ name: 'ContainedIn', type: 'containedIn', typeVersion: 1, parameters: {} }),
		continueOnFail: () => continueOnFail,
		getExecutionCancelSignal: () => signal,
		helpers: {
			httpRequest: answer,
			httpRequestWithAuthentication: async function (name, o) {
				if (name !== 'containedInApi') throw new Error(`unknown credential ${name}`);
				return await answer({ ...o, headers: { ...o.headers, Authorization: `Bearer ${KEY}` } });
			},
			prepareBinaryData: async (data, fileName) => ({ data: data.toString('base64'), fileName }),
			getBinaryDataBuffer: async () => binary,
		},
	};
	try {
		const [out] = await new ContainedIn().execute.call(ctx);
		return { out, requests };
	} catch (error) {
		return { error, requests };
	}
}

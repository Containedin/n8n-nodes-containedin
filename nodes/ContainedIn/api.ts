import {
	NodeOperationError,
	sleep,
	type IDataObject,
	type IExecuteFunctions,
	type IHttpRequestOptions,
	type ILoadOptionsFunctions,
	type JsonObject,
} from 'n8n-workflow';

// The only host this package ever talks to. The API's replies also name an address for
// commands and files; it is this same one, and we do not follow any other.
export const API = 'https://api.containedin.com';
const EXECD_PORT = 44772;
const MIB = 1024 * 1024;
const TEXT_LIMIT = 64 * MIB;
export const FILE_LIMIT = 256 * MIB;

type Context = IExecuteFunctions | ILoadOptionsFunctions;

interface Reply {
	statusCode: number;
	headers: IDataObject;
	body: unknown;
}

export interface CommandResult extends IDataObject {
	stdout: string;
	stderr: string;
	exitCode: number;
	timedOut: boolean;
	durationMs: number;
}

function asText(body: unknown): string {
	if (typeof body === 'string') return body;
	if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
	return body === undefined || body === null ? '' : JSON.stringify(body);
}

function parse(body: unknown): JsonObject {
	try {
		const value = JSON.parse(asText(body)) as unknown;
		return value !== null && typeof value === 'object' ? (value as JsonObject) : {};
	} catch {
		return {};
	}
}

/**
 * One request. `token` (a sandbox's own token) or, without it, the account's key.
 * Never throws the HTTP client's own error: that one carries the request's headers.
 */
async function send(ctx: Context, options: IHttpRequestOptions, token?: string): Promise<Reply> {
	const request: IHttpRequestOptions = {
		encoding: 'text',
		maxResponseBodyBytes: TEXT_LIMIT,
		timeout: 120_000,
		...options,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		disableFollowRedirect: true,
	};
	let reason: string;
	try {
		if (token !== undefined) {
			request.headers = { ...request.headers, 'X-EXECD-ACCESS-TOKEN': token };
			return (await ctx.helpers.httpRequest(request)) as Reply;
		}
		return (await ctx.helpers.httpRequestWithAuthentication.call(
			ctx,
			'containedInApi',
			request,
		)) as Reply;
	} catch (error) {
		reason = error instanceof Error ? error.message : 'unknown error';
	}
	throw new NodeOperationError(ctx.getNode(), `The request to ContainedIn failed: ${reason}`);
}

function refuse(ctx: Context, reply: Reply): never {
	const { code, message } = parse(reply.body);
	if (reply.statusCode === 401) {
		throw new NodeOperationError(ctx.getNode(), 'ContainedIn did not accept the API key', {
			description:
				'Check the key in the ContainedIn credential, or create a new one at https://containedin.com/account#keys',
		});
	}
	throw new NodeOperationError(
		ctx.getNode(),
		typeof message === 'string' && message !== ''
			? message
			: `ContainedIn answered with HTTP ${reply.statusCode}`,
		{ description: `HTTP ${reply.statusCode}${typeof code === 'string' ? `, ${code}` : ''}` },
	);
}

export async function api(
	ctx: Context,
	method: 'GET' | 'POST' | 'DELETE',
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<JsonObject> {
	const reply = await send(ctx, {
		method,
		url: `${API}${path}`,
		qs,
		...(body && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
	});
	if (reply.statusCode < 200 || reply.statusCode > 299) refuse(ctx, reply);
	return parse(reply.body);
}

/** An id goes into a URL path, and may come from an AI agent: letters, digits and dashes only. */
export function checkId(ctx: Context, value: unknown, what: string): string {
	const id = String(value ?? '').trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(id)) {
		throw new NodeOperationError(ctx.getNode(), `${what} is missing or not valid`);
	}
	return id;
}

function stateOf(sandbox: JsonObject): { state: string; message: string } {
	const status = (sandbox.status ?? {}) as JsonObject;
	return { state: String(status.state ?? ''), message: String(status.message ?? '') };
}

/** Create a sandbox and wait until it runs. One that does not start is deleted again. */
export async function createSandbox(
	ctx: IExecuteFunctions,
	body: IDataObject,
): Promise<JsonObject> {
	let sandbox = await api(ctx, 'POST', '/v1/sandboxes', body);
	const id = checkId(ctx, sandbox.id, 'The id of the new sandbox');
	const giveUp = Date.now() + 5 * 60_000;
	let running = false;
	try {
		while (stateOf(sandbox).state === 'Pending') {
			if (ctx.getExecutionCancelSignal()?.aborted || Date.now() > giveUp) {
				throw new NodeOperationError(ctx.getNode(), 'The sandbox did not start in time');
			}
			await sleep(1000);
			sandbox = await api(ctx, 'GET', `/v1/sandboxes/${id}`);
		}
		const { state, message } = stateOf(sandbox);
		if (state !== 'Running') {
			throw new NodeOperationError(
				ctx.getNode(),
				`The sandbox did not start: ${message || state || 'unknown state'}`,
			);
		}
		running = true;
	} finally {
		if (!running) await endQuietly(ctx, id);
	}
	return sandbox;
}

/** Delete a sandbox whatever happened before. True once ContainedIn has confirmed it. */
export async function endQuietly(ctx: IExecuteFunctions, id: string): Promise<boolean> {
	for (let attempt = 0; attempt < 3; attempt++) {
		if (attempt > 0) await sleep(1000 * attempt);
		try {
			await api(ctx, 'DELETE', `/v1/sandboxes/${id}`);
			return true;
		} catch {
			// Tried again above. The sandbox's own time limit ends it if all of these fail.
		}
	}
	return false;
}

/** A request about commands or files, with the sandbox's own token instead of the API key. */
async function inSandbox(
	ctx: IExecuteFunctions,
	id: string,
	options: IHttpRequestOptions,
): Promise<Reply> {
	const endpoint = await api(ctx, 'GET', `/v1/sandboxes/${id}/endpoints/${EXECD_PORT}`);
	const token = ((endpoint.headers ?? {}) as JsonObject)['X-EXECD-ACCESS-TOKEN'];
	if (typeof token !== 'string') {
		throw new NodeOperationError(ctx.getNode(), 'ContainedIn gave no access to the sandbox');
	}
	const giveUp = Date.now() + 60_000;
	for (;;) {
		const reply = await send(ctx, options, token);
		if (reply.statusCode >= 200 && reply.statusCode < 300) return reply;
		// Still starting: nothing has run or been written yet, so asking again is safe.
		const notReady = reply.statusCode === 503 && parse(reply.body).code === 'SANDBOX_NOT_READY';
		if (!notReady || Date.now() > giveUp) refuse(ctx, reply);
		await sleep(1000);
	}
}

export async function runCommand(
	ctx: IExecuteFunctions,
	id: string,
	command: string,
	options: { cwd?: string; envs?: IDataObject; seconds: number },
): Promise<CommandResult> {
	const started = Date.now();
	const reply = await inSandbox(ctx, id, {
		method: 'POST',
		url: `${API}/command`,
		headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
		body: JSON.stringify({
			command,
			timeout: options.seconds * 1000,
			...(options.cwd && { cwd: options.cwd }),
			...(options.envs && { envs: options.envs }),
		}),
		timeout: (options.seconds + 60) * 1000,
		abortSignal: ctx.getExecutionCancelSignal(),
	});

	let stdout = '';
	let stderr = '';
	let exitCode: number | undefined;
	for (const line of asText(reply.body).split('\n')) {
		if (!line.startsWith('data:')) continue;
		const event = parse(line.slice(5));
		if (event.type === 'stdout') stdout += String(event.text ?? '');
		else if (event.type === 'stderr') stderr += String(event.text ?? '');
		else if (event.type === 'execution_complete') exitCode = 0;
		else if (event.type === 'error') {
			const error = (event.error ?? {}) as JsonObject;
			if (typeof error.exit_code !== 'number') {
				throw new NodeOperationError(
					ctx.getNode(),
					`The command could not be run: ${String(error.evalue ?? 'unknown error')}`,
				);
			}
			exitCode = error.exit_code;
		}
	}
	if (exitCode === undefined) {
		throw new NodeOperationError(
			ctx.getNode(),
			'The connection ended before the command did, so its result is unknown',
		);
	}
	const durationMs = Date.now() - started;
	const timedOut = exitCode === 137 && durationMs >= options.seconds * 1000;
	return { stdout, stderr, exitCode, timedOut, durationMs };
}

export async function readFile(ctx: IExecuteFunctions, id: string, path: string): Promise<Buffer> {
	const reply = await inSandbox(ctx, id, {
		method: 'GET',
		url: `${API}/files/download`,
		qs: { path },
		encoding: 'arraybuffer',
		maxResponseBodyBytes: FILE_LIMIT,
		timeout: 10 * 60_000,
	});
	return Buffer.isBuffer(reply.body) ? reply.body : Buffer.from(reply.body as ArrayBuffer);
}

export async function writeFile(
	ctx: IExecuteFunctions,
	id: string,
	path: string,
	content: Buffer,
): Promise<void> {
	let boundary: string;
	do {
		boundary = `n8n-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
	} while (content.includes(boundary) || path.includes(boundary));
	const part = (name: string, type: string) =>
		`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`;
	await inSandbox(ctx, id, {
		method: 'POST',
		url: `${API}/files/upload`,
		headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
		body: Buffer.concat([
			Buffer.from(`${part('metadata', 'application/json')}${JSON.stringify({ path })}\r\n`),
			Buffer.from(part('file', 'application/octet-stream')),
			content,
			Buffer.from(`\r\n--${boundary}--\r\n`),
		]),
		timeout: 10 * 60_000,
	});
}

/** Every page of a list, or the first `limit` items. */
export async function list(ctx: Context, path: string, limit?: number): Promise<JsonObject[]> {
	const found: JsonObject[] = [];
	for (let page = 1; ; page++) {
		const reply = await api(ctx, 'GET', path, undefined, { page, pageSize: 100 });
		found.push(...((reply.items ?? []) as JsonObject[]));
		const more = ((reply.pagination ?? {}) as JsonObject).hasNextPage === true;
		if (limit !== undefined && found.length >= limit) return found.slice(0, limit);
		if (!more) return found;
	}
}

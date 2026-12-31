import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEY, run } from './harness.mjs';

const ID = 'abc123def456';
const json = (statusCode, body) => ({ statusCode, headers: {}, body: JSON.stringify(body) });
const sse = (...events) => ({
	statusCode: 200,
	headers: {},
	body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''),
});
const DONE = { type: 'execution_complete', exit_code: 0 };

/** The API with one sandbox; `over` answers first and may return undefined. */
const server = (over = () => undefined) => {
	return async (o) => {
		const { pathname } = new URL(o.url);
		const special = over(o, pathname);
		if (special) return special;
		if (o.method === 'POST' && pathname === '/v1/sandboxes')
			return json(202, { id: ID, status: { state: 'Running' } });
		if (o.method === 'DELETE') return { statusCode: 204, headers: {}, body: '' };
		if (pathname.endsWith('/endpoints/44772'))
			return json(200, {
				endpoint: 'evil.example.com',
				headers: { 'X-EXECD-ACCESS-TOKEN': 'sandbox-token' },
			});
		if (pathname === '/command') return sse({ type: 'stdout', text: 'hi\n' }, DONE);
		throw new Error(`unexpected ${o.method} ${pathname}`);
	};
};
const once = { resource: 'command', operation: 'runOnce', command: 'echo hi' };
const deletes = (requests) => requests.filter((r) => r.method === 'DELETE').length;

test('runs a command in a new sandbox and ends it', async () => {
	const { out, requests } = await run(server(), once);
	assert.equal(out[0].json.stdout, 'hi\n');
	assert.equal(out[0].json.exitCode, 0);
	assert.equal(out[0].json.sandboxEnded, true);
	const body = JSON.parse(requests[0].body);
	assert.equal(body.timeout, 360);
	assert.equal(body.extensions['contained.previews'], 'off');
	assert.equal(deletes(requests), 1);
});

test('the key and the sandbox token go to api.containedin.com only, and never together', async () => {
	const { requests } = await run(server(), once);
	for (const r of requests) {
		assert.equal(new URL(r.url).origin, 'https://api.containedin.com');
		assert.equal(r.disableFollowRedirect, true);
		assert.ok(!(r.headers?.Authorization && r.headers?.['X-EXECD-ACCESS-TOKEN']));
	}
});

test('a failed command returns its exit code', async () => {
	const { out } = await run(
		server((o, p) =>
			p === '/command'
				? sse(
						{ type: 'stderr', text: 'no\n' },
						{ type: 'error', error: { ename: 'CommandExecError', evalue: '3', exit_code: 3 } },
					)
				: undefined,
		),
		once,
	);
	assert.deepEqual([out[0].json.exitCode, out[0].json.stderr], [3, 'no\n']);
});

for (const [name, reply] of [
	['a cut connection', sse({ type: 'stdout', text: 'half' })],
	['a command that could not be run', sse({ type: 'error', error: { evalue: 'gone' } })],
	['a refused command', json(500, { code: 'RUNTIME_ERROR', message: 'broken' })],
]) {
	test(`${name} is an error, the command is sent once and the sandbox is ended`, async () => {
		const { error, requests } = await run(
			server((o, p) => (p === '/command' ? reply : undefined)),
			once,
		);
		assert.ok(error);
		assert.equal(requests.filter((r) => r.url.endsWith('/command')).length, 1);
		assert.equal(deletes(requests), 1);
	});
}

test('a sandbox that is not ready yet is asked again', async () => {
	let asked = 0;
	const { out } = await run(
		server((o, p) =>
			p === '/command' && asked++ === 0 ? json(503, { code: 'SANDBOX_NOT_READY' }) : undefined,
		),
		once,
	);
	assert.equal(out[0].json.exitCode, 0);
	assert.equal(asked, 2);
});

test('a sandbox that fails to start is ended', async () => {
	const { error, requests } = await run(
		server((o, p) => {
			if (o.method === 'POST' && p === '/v1/sandboxes')
				return json(202, { id: ID, status: { state: 'Pending' } });
			if (o.method === 'GET' && p === `/v1/sandboxes/${ID}`)
				return json(200, { id: ID, status: { state: 'Failed', message: 'no room' } });
		}),
		once,
	);
	assert.match(error.message, /no room/);
	assert.equal(deletes(requests), 1);
});

test('a run cancelled while its sandbox starts stops waiting and ends it', async () => {
	const abort = new AbortController();
	let polls = 0;
	const { error, requests } = await run(
		server((o, p) => {
			const pending = json(202, { id: ID, status: { state: 'Pending' } });
			if (o.method === 'POST' && p === '/v1/sandboxes') return pending;
			if (o.method === 'GET' && p === `/v1/sandboxes/${ID}`) {
				abort.abort();
				// Without the check the wait would go on; this ends it so that the test can fail.
				return ++polls < 3 ? pending : json(200, { id: ID, status: { state: 'Running' } });
			}
		}),
		once,
		{ signal: abort.signal },
	);
	assert.ok(error);
	assert.equal(polls, 1);
	assert.equal(requests.filter((r) => r.url.endsWith('/command')).length, 0);
	assert.equal(deletes(requests), 1);
});

test('an environment variable name that is not one is refused before anything starts', async () => {
	for (const name of ['', '1A', 'A B', 'A=B', 'A;id', 'A\n']) {
		for (const params of [once, { resource: 'sandbox', operation: 'create' }]) {
			const { error, requests } = await run(server(), {
				...params,
				options: { envVars: { variable: [{ name, value: 'x' }] } },
			});
			assert.match(error?.message ?? '', /environment variable name/, JSON.stringify(name));
			assert.equal(requests.length, 0);
		}
	}
});

test('a delete that fails is tried again, and said when it never works', async () => {
	const { out, requests } = await run(
		server((o) => (o.method === 'DELETE' ? json(503, {}) : undefined)),
		once,
	);
	assert.equal(out[0].json.sandboxEnded, false);
	assert.equal(out[0].json.stdout, 'hi\n');
	assert.equal(deletes(requests), 3);
});

// The HTTP client keeps the key in its error's fields (config, request), not in its message,
// and the message is all we pass on. This fails if either ever changes in our code.
test('no error carries the key', async () => {
	const failing = async (o) => {
		throw Object.assign(new Error('connect ECONNREFUSED'), { config: o, request: o });
	};
	for (const fetcher of [failing, server((o) => json(401, { message: 'no' }))]) {
		const { error } = await run(fetcher, once);
		const { inspect } = await import('node:util');
		const seen = inspect(error, { depth: 20, showHidden: true }) + JSON.stringify(error);
		assert.ok(!seen.includes(KEY), seen);
	}
});

test('an id that is not one never reaches a URL', async () => {
	for (const sandboxId of ['../_budget', 'a/b', '', 'x?y=1', '%2e%2e']) {
		const { error, requests } = await run(server(), {
			resource: 'sandbox',
			operation: 'end',
			sandboxId,
		});
		assert.ok(error, sandboxId);
		assert.equal(requests.length, 0);
	}
});

test('options become the request', async () => {
	const { requests } = await run(server(), {
		resource: 'sandbox',
		operation: 'create',
		options: {
			size: 'small',
			internet: 'off',
			storedNames: ' anthropic-main ',
			envVars: { variable: [{ name: 'A', value: 'b "c"' }] },
		},
	});
	const body = JSON.parse(requests[0].body);
	assert.equal(body.tier, 'small');
	assert.deepEqual(body.env, { A: 'b "c"' });
	assert.deepEqual(body.extensions, {
		'contained.egress': 'off',
		'contained.secrets': 'anthropic-main',
	});
});

test('a snapshot is started by its id, at its own size', async () => {
	const { requests } = await run(server(), {
		resource: 'sandbox',
		operation: 'create',
		startFrom: 'snap-0123456789',
		options: { size: 'small' },
	});
	const body = JSON.parse(requests[0].body);
	assert.equal(body.snapshotId, 'snap-0123456789');
	assert.ok(!('image' in body) && !('tier' in body));
});

test('one failing item does not stop the others when n8n is told to continue', async () => {
	const { out } = await run(
		server(),
		{ resource: 'sandbox', operation: 'end', sandboxId: (i) => (i === 0 ? 'a/b' : ID) },
		{ items: 2, continueOnFail: true },
	);
	assert.ok(out[0].json.error);
	assert.equal(out[1].json.ended, true);
	assert.deepEqual(
		out.map((o) => o.pairedItem.item),
		[0, 1],
	);
});

// Every operation against the real API: CONTAINEDIN_KEY_FILE=<file> node test/live.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ContainedIn, live, run } from './harness.mjs';

const fetcher = live(readFileSync(process.env.CONTAINEDIN_KEY_FILE, 'utf8').trim());
const go = async (label, params, extra) => {
	const { out, error } = await run(fetcher, params, extra);
	if (error) throw new Error(`${label}: ${error.message} (${error.description ?? ''})`);
	console.log('ok  ', label);
	return out;
};
const command = (operation, text, more = {}) => ({
	resource: 'command',
	operation,
	command: text,
	...more,
});
const small = { size: 'small' };

const [once] = await go(
	'command.runOnce',
	command('runOnce', 'echo "$GREETING"; pwd; echo err >&2; exit 3', {
		options: {
			...small,
			cwd: '/tmp',
			envVars: { variable: [{ name: 'GREETING', value: `it's "$(id)"` }] },
		},
	}),
);
assert.equal(once.json.stdout, `it's "$(id)"\n/tmp\n`);
assert.deepEqual(
	[once.json.stderr, once.json.exitCode, once.json.sandboxEnded],
	['err\n', 3, true],
);
const gone = await run(fetcher, {
	resource: 'sandbox',
	operation: 'get',
	sandboxId: once.json.sandboxId,
});
assert.ok(gone.error || gone.out[0].json.status.state !== 'Running');
console.log(
	'ok   the sandbox of runOnce is gone:',
	gone.error?.message ?? gone.out[0].json.status.state,
);

const [off] = await go(
	'command.runOnce, internet off',
	command('runOnce', 'curl -sS -m 5 https://example.com', {
		options: { ...small, internet: 'off' },
	}),
);
assert.notEqual(off.json.exitCode, 0);
const abort = new AbortController();
setTimeout(() => abort.abort(), 4000);
const cancelled = await run(fetcher, command('runOnce', 'sleep 50', { options: small }), {
	signal: abort.signal,
});
assert.ok(cancelled.error);
assert.equal(cancelled.requests.at(-1).method, 'DELETE');
console.log('ok   a cancelled run ends its sandbox:', cancelled.error.message);

const [made] = await go('sandbox.create', {
	resource: 'sandbox',
	operation: 'create',
	options: small,
});
const { sandboxId } = made.json;
let snapshotId, copy;
try {
	const at = { sandboxId };
	const bytes = Buffer.from(Array.from({ length: 70000 }, (_, i) => (i * 7) % 256));
	const path = `/root/new dir/it's "ü".bin`;
	await go(
		'file.write binary',
		{ resource: 'file', operation: 'write', ...at, path, binary: true, binaryField: 'data' },
		{ binary: bytes },
	);
	const [back] = await go('file.read binary', {
		resource: 'file',
		operation: 'read',
		...at,
		path,
		binary: true,
		outputField: 'data',
	});
	assert.ok(Buffer.from(back.binary.data.data, 'base64').equals(bytes));
	await go('file.write text', {
		resource: 'file',
		operation: 'write',
		...at,
		path: '/root/a.txt',
		content: 'héllo\r\n--x--\n',
	});
	const [text] = await go('file.read text', {
		resource: 'file',
		operation: 'read',
		...at,
		path: '/root/a.txt',
	});
	assert.equal(text.json.content, 'héllo\r\n--x--\n');
	const missing = await run(fetcher, { resource: 'file', operation: 'read', ...at, path: '/nope' });
	console.log('ok   a missing file:', missing.error.message);
	await go(
		'command.run',
		command(
			'run',
			'(setsid python3 -m http.server 3000 --bind 0.0.0.0 >/dev/null 2>&1 &); sleep 1',
			at,
		),
	);
	const [url] = await go('sandbox.getUrl', {
		resource: 'sandbox',
		operation: 'getUrl',
		...at,
		port: 3000,
	});
	assert.equal((await fetch(url.json.url)).status, 200);
	console.log('ok   the public URL answers 200');
	await go('sandbox.get', { resource: 'sandbox', operation: 'get', ...at });
	const many = await go('sandbox.getMany', {
		resource: 'sandbox',
		operation: 'getMany',
		returnAll: true,
	});
	assert.ok(many.some((m) => m.json.sandboxId === sandboxId));
	const [snap] = await go('snapshot.create', {
		resource: 'snapshot',
		operation: 'create',
		...at,
		snapshotName: 'n8n node test',
	});
	({ snapshotId } = snap.json);
	console.log('     snapshot answer:', JSON.stringify(snap.json));
	const snaps = await go('snapshot.getMany', {
		resource: 'snapshot',
		operation: 'getMany',
		returnAll: true,
	});
	assert.ok(snaps.some((s) => s.json.snapshotId === snapshotId));
	const ctx = {
		helpers: {
			httpRequestWithAuthentication: (n, o) =>
				fetcher({ ...o, headers: { ...o.headers, Authorization: 'x' } }),
		},
		getNode: () => ({}),
	};
	const options = await new ContainedIn().methods.loadOptions.getEnvironments.call(ctx);
	assert.ok(
		options.some((o) => o.value === 'ubuntu:26.04') && options.some((o) => o.value === snapshotId),
	);
	console.log('ok   the Start From list:', options.length, 'entries');
	[copy] = await go('sandbox.create from the snapshot', {
		resource: 'sandbox',
		operation: 'create',
		startFrom: snapshotId,
	});
	const [kept] = await go(
		'command.run in the copy',
		command('run', 'cat /root/a.txt', { sandboxId: copy.json.sandboxId }),
	);
	assert.equal(kept.json.exitCode, 0);
} finally {
	if (copy)
		await go('sandbox.end (copy)', {
			resource: 'sandbox',
			operation: 'end',
			sandboxId: copy.json.sandboxId,
		});
	await go('sandbox.end', { resource: 'sandbox', operation: 'end', sandboxId });
	if (snapshotId)
		await go('snapshot.delete', { resource: 'snapshot', operation: 'delete', snapshotId });
}

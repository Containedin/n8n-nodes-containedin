// The README's example must be a workflow this node can run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ContainedIn } from './harness.mjs';

test('the README example names this node and only parameters it has', () => {
	const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
	const { nodes } = JSON.parse(readme.match(/```json\n([\s\S]*?)```/)[1]);
	const node = nodes.find((n) => n.type === 'n8n-nodes-containedin.containedIn');
	const { properties } = new ContainedIn().description;
	for (const name of Object.keys(node.parameters)) {
		assert.ok(
			properties.some((p) => p.name === name),
			name,
		);
	}
	const known = properties.find((p) => p.name === 'options').options.map((o) => o.name);
	for (const name of Object.keys(node.parameters.options)) assert.ok(known.includes(name), name);
});

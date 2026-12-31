# n8n-nodes-containedin

Let's assume you want to run a Python script as part of an n8n workflow. Unfortunately you haven't got Python installed on the server running n8n.

Using the `n8n-nodes-containedin` community node you can run the script in a ContainedIn sandbox. It takes about a second to start a new Linux machine with Python already installed. Once the script has finished the output and exit code are returned to your workflow and the machine is deleted, even if the script failed.

Of course, having Python installed on the server doesn't necessarily mean you'd want to run the script on it. Particularly if an AI model has just written it for you.

## Install

In n8n, open **Settings > Community nodes > Install** and enter `n8n-nodes-containedin`. You need to be an owner or admin of the instance. n8n's guide: [Install community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

## Credentials

1. Create an API key at [containedin.com/account](https://containedin.com/account#keys).
2. In n8n, create a **ContainedIn API** credential and paste the key.

n8n tests the key by listing the environments your account can start, which costs nothing. The node sends the key to `api.containedin.com` and nowhere else.

## Operations

| Resource | Operation | What it does |
|---|---|---|
| Command | Run in a New Sandbox | Starts a sandbox, runs the command, returns the result and ends the sandbox |
| Command | Run in an Existing Sandbox | Runs a command in a sandbox from an earlier step |
| Sandbox | Create | Starts a sandbox for later steps. Returns its `sandboxId` |
| Sandbox | End | Deletes a sandbox and everything in it |
| Sandbox | Get, Get Many | The state of one sandbox, or of all in your account |
| Sandbox | Get Public URL | The web address of a port in the sandbox. Anyone with the address can open it |
| File | Read, Write | Text, or an n8n file |
| Snapshot | Create, Get Many, Delete | Saves a sandbox, so that later runs start from it |

A command returns `stdout`, `stderr`, `exitCode`, `timedOut` and `durationMs`. **A command that fails does not fail the step**: check `exitCode` with an IF node.

### Options

- **Environment Variables**: the safe way to pass data from earlier nodes to a command. Add a variable `TITLE` with the value `{{ $json.title }}`, and write `"$TITLE"` in the command. If you paste `{{ $json.title }}` into the command itself, whoever wrote that title can run commands in your sandbox.
- **Secret Names**: secrets stored in your ContainedIn account. The sandbox can use them but never read them, and the workflow holds only their names. This is early access, so your account must have it.
- **Internet Access**: on, off, or only the package registries (with or without GitHub).
- **Size** and **Working Directory**.

### Time limits

A command is stopped at its time limit (10 minutes unless you change it, 55 at most). A sandbox from **Create** is deleted at the end of its lifetime (30 minutes unless you change it), even if the workflow never reaches its **End** step.

## Example workflow

Copy this and paste it into an n8n workflow, then choose your credential in the ContainedIn node.

```json
{
  "nodes": [
    {
      "id": "5f0b1c1e-0001-4000-8000-000000000001",
      "name": "Start",
      "type": "n8n-nodes-base.manualTrigger",
      "typeVersion": 1,
      "position": [0, 0],
      "parameters": {}
    },
    {
      "id": "5f0b1c1e-0001-4000-8000-000000000002",
      "name": "Run a script",
      "type": "n8n-nodes-containedin.containedIn",
      "typeVersion": 1,
      "position": [220, 0],
      "parameters": {
        "resource": "command",
        "operation": "runOnce",
        "startFrom": "ubuntu:26.04",
        "command": "python3 -c 'import os; print(\"Hello\", os.environ[\"NAME\"])'",
        "commandMinutes": 1,
        "options": {
          "internet": "off",
          "envVars": { "variable": [{ "name": "NAME", "value": "n8n" }] }
        }
      }
    }
  ],
  "connections": {
    "Start": { "main": [[{ "node": "Run a script", "type": "main", "index": 0 }]] }
  }
}
```

It returns `Hello n8n`, with the exit code 0.

## As a tool for an AI agent

Connect the node to an AI Agent as a tool, and let the model fill in the command. Two settings are worth making yourself: turn internet access off when the task does not need it, and keep the time limit short.

## What we store

ContainedIn records the commands you run (never their output) for 30 days, so that you can see an account's history. n8n keeps the output of each step in its own execution data.

## Compatibility

Tested with n8n 3.7.6.

## Help

Questions and bugs: [Containedin/feedback](https://github.com/Containedin/feedback/issues). It is public, so leave out keys and links that carry one.

## License

[MIT](LICENSE)

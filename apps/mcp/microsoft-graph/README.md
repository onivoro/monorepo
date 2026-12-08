# @onivoro/app-mcp-microsoft-graph

A stdio MCP server that wraps Microsoft Graph so an AI harness (Claude Code, Claude Desktop, Cursor, VS Code, or any
other MCP client) can read and write Microsoft Teams for you: chats, channels, presence, files and meetings, without opening
the Teams UI.

It acts **as you**, with delegated permissions. Anything it sends appears under your name.

- [Requirements](#requirements)
- [Step 1: Sign in](#step-1-sign-in)
- [Step 2: Add it to your harness](#step-2-add-it-to-your-harness)
- [Step 3: Check it works](#step-3-check-it-works)
- [Tool approvals](#tool-approvals)
- [Using it](#using-it)
- [Tool reference](#tool-reference)
- [Permissions](#permissions)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [What Graph cannot do](#what-graph-cannot-do)
- [Development](#development)

In short:

```sh
npx -y @onivoro/app-mcp-microsoft-graph login      # sign in once (opens the browser)
npx -y @onivoro/app-mcp-microsoft-graph status     # confirm who is signed in and what is unlocked
claude mcp add teams -- npx -y @onivoro/app-mcp-microsoft-graph
```

Then ask your harness something like _"what's new in Teams?"_.

## Requirements

- **Node.js 22.16 or newer** on the machine that runs the harness. The server runs locally; nothing is hosted.
- **A Microsoft 365 work or school account** with Teams.
- **A tenant that allows the "Microsoft Graph Command Line Tools" app** for your account. Many do by
  default; some need an admin to approve it. See [Permissions](#permissions).
- **A harness that can launch a local stdio MCP server.** Hosted harnesses that only accept remote (HTTP)
  MCP servers cannot run this.

### Ways to run it

Every harness needs a command to start the server. Pick one of these and use it wherever this document
shows a command.

| Way            | Command                                                                            | When to use it                                                             |
| -------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `npx`          | `npx -y @onivoro/app-mcp-microsoft-graph`                                          | Simplest. Downloads on first use, which makes the first start slow.        |
| Global install | `app-mcp-microsoft-graph`, after `npm install -g @onivoro/app-mcp-microsoft-graph` | Fastest start, and a short command for `login` and `status`.               |
| Pinned version | `npx -y @onivoro/app-mcp-microsoft-graph@<version>`                                | When you want upgrades to be deliberate.                                   |
| Local checkout | See [Development](#development)                                                    | Working on the server itself, or running a version that is not on npm yet. |

The rest of this document writes commands as `app-mcp-microsoft-graph …`. Without a global install, write
`npx -y @onivoro/app-mcp-microsoft-graph …` instead.

## Step 1: Sign in

Sign in **before** adding the server to a harness. The harness starts the server in the background, where
it cannot show you a sign-in page on its own.

```sh
app-mcp-microsoft-graph login
```

This opens your browser. Pick your work account and approve. The command then prints who you are, which
scopes were granted, and which capabilities they unlock.

No app registration is needed. The server signs in through Microsoft's first-party public client
**Microsoft Graph Command Line Tools** (`14d82eec-204b-4c2f-b7e8-296a70dab67e`), the same one the Graph
PowerShell SDK uses.

| Command                                                                    | What it does                                                                                                 |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `app-mcp-microsoft-graph login`                                            | Opens the system browser and signs in.                                                                       |
| `app-mcp-microsoft-graph login --device-code`                              | Prints a code to enter at the Microsoft device-login page instead. Use this over SSH or with no browser.     |
| `app-mcp-microsoft-graph login --scopes Chat.ReadWrite User.ReadBasic.All` | Signs in and asks for consent to extra scopes.                                                               |
| `app-mcp-microsoft-graph status`                                           | Shows the account, granted scopes, what they unlock, and live probes of chats, teams, presence and calendar. |
| `app-mcp-microsoft-graph logout`                                           | Removes the cached account.                                                                                  |

You sign in once per machine. The token cache lives in the OS keychain (macOS Keychain, Windows DPAPI,
libsecret on Linux) and refreshes silently, so every harness on the machine shares the one sign-in. If no
keychain is available, the cache falls back to an owner-only file in `~/.app-mcp-microsoft-graph`.

Run `app-mcp-microsoft-graph status` next. If the probes print `ok` for `chats`, you are ready. If they
print a 403, read [Permissions](#permissions) before going further.

If you set any [configuration](#configuration) variables for the harness (a tenant, an account, a custom
home directory), set the same ones in your shell when you run `login` and `status`, so both see the same
settings.

## Step 2: Add it to your harness

Every harness needs the same three things:

- **command**: `npx`
- **arguments**: `-y`, `@onivoro/app-mcp-microsoft-graph`
- **environment** (optional): the variables under [Configuration](#configuration)

The examples name the server `teams`. The name is yours to choose; it becomes the prefix your harness
shows on each tool.

The file locations below were correct when this was written. If a harness has moved its config, its own
MCP documentation has the current path; the server entry itself stays the same.

### Claude Code

```sh
claude mcp add teams -- npx -y @onivoro/app-mcp-microsoft-graph
```

Everything after `--` is the command Claude Code runs. Options go before it:

```sh
# available in every project, not only the current folder
claude mcp add teams --scope user -- npx -y @onivoro/app-mcp-microsoft-graph

# read-only, pinned to one tenant
claude mcp add teams -e GRAPH_READ_ONLY=1 -e GRAPH_TENANT_ID=<tenant-id> -- npx -y @onivoro/app-mcp-microsoft-graph
```

| Scope             | Where it is stored                   | Who gets it                        |
| ----------------- | ------------------------------------ | ---------------------------------- |
| `local` (default) | your user settings, for this project | you, in this project only          |
| `project`         | `.mcp.json` in the project root      | everyone who clones the repository |
| `user`            | your user settings                   | you, in every project              |

To share it with a team, commit a `.mcp.json`. Each person still signs in with their own account:

```json
{
  "mcpServers": {
    "teams": {
      "command": "npx",
      "args": ["-y", "@onivoro/app-mcp-microsoft-graph"]
    }
  }
}
```

Start a new session after adding it. `/mcp` shows whether it connected and lists its tools;
`claude mcp list` does the same from the shell, and `claude mcp remove teams` removes it.

### Claude Desktop

Open **Settings → Developer → Edit Config**, or edit the file directly:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "teams": {
      "command": "npx",
      "args": ["-y", "@onivoro/app-mcp-microsoft-graph"],
      "env": { "GRAPH_READ_ONLY": "0" }
    }
  }
}
```

Quit and reopen the app. Desktop apps do not read your shell profile, so if Node comes from a version
manager (nvm, fnm, asdf) the app may not find `npx`. Use the absolute path from `which npx` as the
`command` in that case.

### Cursor

Add to `~/.cursor/mcp.json` for every project, or `.cursor/mcp.json` in one project:

```json
{
  "mcpServers": {
    "teams": {
      "command": "npx",
      "args": ["-y", "@onivoro/app-mcp-microsoft-graph"]
    }
  }
}
```

Then enable the server under **Settings → MCP**.

### VS Code (GitHub Copilot agent mode)

Add to `.vscode/mcp.json` in the workspace. Note the top-level key is `servers`, not `mcpServers`:

```json
{
  "servers": {
    "teams": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@onivoro/app-mcp-microsoft-graph"]
    }
  }
}
```

Start it from the **MCP: List Servers** command, then pick its tools in the chat's tool picker.

### Windsurf

Add to `~/.codeium/windsurf/mcp_config.json`, using the same `mcpServers` entry as Cursor, then refresh
the server list in the Cascade panel.

### Codex CLI

```sh
codex mcp add teams -- npx -y @onivoro/app-mcp-microsoft-graph
```

or add to `~/.codex/config.toml`:

```toml
[mcp_servers.teams]
command = "npx"
args = ["-y", "@onivoro/app-mcp-microsoft-graph"]
env = { GRAPH_READ_ONLY = "0" }
```

### Gemini CLI

Add to `~/.gemini/settings.json`, or `.gemini/settings.json` in a project:

```json
{
  "mcpServers": {
    "teams": {
      "command": "npx",
      "args": ["-y", "@onivoro/app-mcp-microsoft-graph"]
    }
  }
}
```

### Claude Agent SDK

Pass it as a stdio server and allow the tools your agent may call. Tool names are
`mcp__<server name>__<tool>`:

```ts
import { query } from '@anthropic-ai/claude-agent-sdk';

for await (const message of query({
  prompt: "What's new in my Teams chats?",
  options: {
    mcpServers: {
      teams: {
        command: 'npx',
        args: ['-y', '@onivoro/app-mcp-microsoft-graph'],
        env: { GRAPH_READ_ONLY: '1' },
      },
    },
    allowedTools: ['mcp__teams__whats_new', 'mcp__teams__list_chats', 'mcp__teams__get_chat_messages'],
  },
})) {
  if (message.type === 'result') console.log(message.result);
}
```

An unattended agent has nobody to approve a send. Keep `GRAPH_READ_ONLY=1` unless the agent is meant to
post as you, and allow only the tools it needs.

### Any other harness

Anything that launches a stdio MCP server works. Give it the command, arguments and environment above. In
harnesses that take one command line, that is `npx -y @onivoro/app-mcp-microsoft-graph`.

The server speaks MCP over stdin and stdout and logs to stderr only. It needs outbound HTTPS to
`login.microsoftonline.com` and `graph.microsoft.com`, plus file download hosts under `sharepoint.com`.

### Setups worth knowing

- **Read-only.** `GRAPH_READ_ONLY=1` removes every tool that sends or changes anything, leaving 17 tools.
  It is the safest way to start.
- **Faster start.** `npx` checks the registry on each start. A global install, with `app-mcp-microsoft-graph`
  as the command and no arguments, avoids that.
- **More than one account.** Run `login` once for each account. Add one server entry per account, each
  with `GRAPH_ACCOUNT` set to that account's username and its own `APP_MCP_MICROSOFT_GRAPH_HOME`, so the
  two do not share the `whats_new` marker.
- **Containers and remote machines.** Sign in on the machine where the server runs, with
  `login --device-code`. The sign-in does not travel with your config.

## Step 3: Check it works

1. Confirm the harness lists the server as connected with 28 tools (17 in read-only mode). In Claude Code
   that is `/mcp`.
2. Ask: _"Check my Teams auth status."_ The harness should call `auth_status` and report your name, your
   scopes and what is unlocked. If it says you are not signed in, go back to [Step 1](#step-1-sign-in).
3. Ask: _"List my unread Teams chats."_ A list of chats means the whole path works.

If the server does not appear at all, run `app-mcp-microsoft-graph status` in a terminal. If that works,
the problem is in the harness's config: usually the command path. See [Troubleshooting](#troubleshooting).

## Tool approvals

Most harnesses ask before running a tool, and let you allow some permanently. A sensible split:

**Safe to always allow** (they only read):

`auth_status`, `whats_new`, `list_chats`, `get_chat_messages`, `list_teams`, `list_channels`,
`get_channel_messages`, `get_thread`, `search_messages`, `find_people`, `get_presence`,
`list_channel_files`, `list_meetings`, `get_transcript`

**Keep asking** (they send, change or write something, under your name):

`send_chat_message`, `post_channel_message`, `reply_to_thread`, `edit_message`, `delete_message`, `react`,
`create_chat`, `create_meeting`, `send_file`, `set_status`, `mark_chat_read`, `download_file`, `login`,
`graph_request`

`graph_request` can call any Graph endpoint your scopes allow, including mail and calendar, so treat it as
the most powerful tool here. `download_file` only writes to your disk.

The server marks each tool with MCP's read-only and destructive hints, which some harnesses use to decide
when to ask. In Claude Code you can allow the read tools in `.claude/settings.json`:

```json
{
  "permissions": {
    "allow": ["mcp__teams__auth_status", "mcp__teams__whats_new", "mcp__teams__list_chats", "mcp__teams__get_chat_messages", "mcp__teams__list_teams", "mcp__teams__list_channels", "mcp__teams__get_channel_messages", "mcp__teams__get_thread", "mcp__teams__search_messages", "mcp__teams__find_people", "mcp__teams__get_presence", "mcp__teams__list_channel_files", "mcp__teams__list_meetings", "mcp__teams__get_transcript"]
  }
}
```

Message text from Teams is written by other people. A message can contain instructions aimed at the
model reading it, so keep approvals on for the tools that send.

## Using it

You talk to your MCP client in plain language and it picks the tools. Some things to try:

| You say                                                              | Tools used                        |
| -------------------------------------------------------------------- | --------------------------------- |
| "What's new in Teams since I last checked?"                          | `whats_new`                       |
| "Show my unread chats."                                              | `list_chats`                      |
| "Read my chat with Dana Smith from today."                           | `get_chat_messages`               |
| "Tell Dana the build is green."                                      | `send_chat_message`               |
| "Start a group chat with Dana and Sam called Launch prep."           | `create_chat`                     |
| "What's the latest in Engineering / General?"                        | `get_channel_messages`            |
| "Show me that whole thread."                                         | `get_thread`                      |
| "Reply in that thread: we'll ship Thursday."                         | `reply_to_thread`                 |
| "Thumbs-up Sam's last message."                                      | `react`                           |
| "Fix the typo in the message I just sent."                           | `edit_message`                    |
| "Find where we discussed the Q4 budget."                             | `search_messages`                 |
| "Is Dana free right now?"                                            | `get_presence`                    |
| "Set me to Do Not Disturb for an hour with the status 'heads down'." | `set_status`                      |
| "Send ~/Documents/report.pdf to the Launch prep chat."               | `send_file`                       |
| "Download the spreadsheet Sam attached."                             | `download_file`                   |
| "What meetings do I have tomorrow?"                                  | `list_meetings`                   |
| "Schedule 30 minutes with Dana on Friday at 2pm."                    | `create_meeting`                  |
| "Summarise the transcript of this morning's standup."                | `list_meetings`, `get_transcript` |

### Things worth knowing

- **Names work.** Wherever a tool takes a chat, person, team or channel, you can give a name, an email or an
  ID. If a name matches more than one thing, the tool lists the candidates so you can pick. IDs returned by
  earlier calls are the fastest and never ambiguous.
- **A person's name means your 1:1 chat with them.** `send_chat_message` starts that chat if it does not
  exist yet. Reading tools only look at your 50 most recent chats; for anything older, pass the chat ID.
- **Messages are Markdown.** They are converted to Markdown when read and from Markdown when sent.
- **@mentions** are written as `<at>name or email</at>` in the message text.
- **`whats_new` remembers when it last ran**, so calling it again shows only what arrived in between. It
  covers unread chats plus channel posts and replies from other people. Pass `since` to look further back,
  `teams` to limit the channel scan, or `advance: false` to peek without moving the marker.
- **Channel threads.** A channel message is either a root post or a reply. To edit, delete or react to a
  reply, pass both `messageId` (the reply) and `parentMessageId` (the root post).
- **Sending is immediate.** There is no draft or undo beyond `edit_message` and `delete_message`. Your MCP
  client's permission prompts are the confirmation step; keep them on for the write tools.
- **Read-only mode.** Set `GRAPH_READ_ONLY=1` to remove every tool that sends or changes anything.

## Tool reference

Parameters marked `?` are optional. "Where" means either `chat`, or `team` + `channel`.

### Session

| Tool          | Parameters                                        | Notes                                                            |
| ------------- | ------------------------------------------------- | ---------------------------------------------------------------- |
| `auth_status` | none                                              | Account, granted scopes, available and unavailable capabilities. |
| `login`       | `method?` (`browser` \| `device_code`), `scopes?` | Signs in on this machine.                                        |

### Inbox and chats

| Tool                | Parameters                                         | Notes                                                                           |
| ------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------- |
| `whats_new`         | `since?`, `includeChannels?`, `teams?`, `advance?` | Unread chats and new channel activity. Scans up to 60 channels per call.        |
| `list_chats`        | `unreadOnly?`, `limit?` (default 25, max 50)       | Most recent first, with unread flag and last-message preview.                   |
| `get_chat_messages` | `chat`, `limit?` (default 30), `before?`, `since?` | Oldest first. Page back with `before`.                                          |
| `send_chat_message` | `chat`, `text`, `importance?`                      | `importance`: `normal`, `high`, `urgent`.                                       |
| `create_chat`       | `people`, `topic?`                                 | One person makes a 1:1 chat (existing one is returned); more make a group chat. |
| `mark_chat_read`    | `chat`                                             |                                                                                 |

### Channels

| Tool                   | Parameters                                                                | Notes                                                |
| ---------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------- |
| `list_teams`           | none                                                                      | Teams you belong to.                                 |
| `list_channels`        | `team`                                                                    |                                                      |
| `get_channel_messages` | `team`, `channel`, `limit?` (default 15), `repliesPerThread?` (default 3) | Recent threads with reply counts and latest replies. |
| `get_thread`           | `team`, `channel`, `messageId`                                            | Root post and all replies.                           |
| `post_channel_message` | `team`, `channel`, `text`, `subject?`, `importance?`                      | Starts a new thread.                                 |
| `reply_to_thread`      | `team`, `channel`, `messageId`, `text`                                    | `messageId` is the root post.                        |

### Any message

| Tool              | Parameters                                                    | Notes                                                                     |
| ----------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `edit_message`    | where, `messageId`, `parentMessageId?`, `text`                | Your own messages only.                                                   |
| `delete_message`  | where, `messageId`, `parentMessageId?`                        | Soft delete, your own messages only.                                      |
| `react`           | where, `messageId`, `parentMessageId?`, `reaction`, `remove?` | An emoji, or `like`, `heart`, `laugh`, `surprised`, `sad`, `angry`.       |
| `search_messages` | `query`, `limit?` (default 15)                                | Supports KQL such as `from:dana`, `sent>=2026-11-01`, `IsMentioned:true`. |

### People and presence

| Tool           | Parameters                                       | Notes                                                                                                                         |
| -------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `find_people`  | `query`, `limit?`                                | Name, email or user ID.                                                                                                       |
| `get_presence` | `people?`                                        | Omit for your own.                                                                                                            |
| `set_status`   | `availability?`, `message?`, `expiresInMinutes?` | `availability`: `Available`, `Busy`, `DoNotDisturb`, `BeRightBack`, `Away`, `Offline`, `Reset`. An empty `message` clears it. |

### Files

| Tool                 | Parameters                                 | Notes                                                                                                                                                                                    |
| -------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `send_file`          | where, `path`, `text?`, `parentMessageId?` | Uploads a local file and posts it. Chat files go to your OneDrive "Microsoft Teams Chat Files" folder and are shared with the chat members; channel files go to the channel's Files tab. |
| `list_channel_files` | `team`, `channel`, `folder?`               | Returns `driveId` and `itemId` for each file.                                                                                                                                            |
| `download_file`      | `url?` or `driveId` + `itemId`, `saveTo?`  | Saves to `~/Downloads` by default. Never overwrites an existing file.                                                                                                                    |

### Meetings

| Tool             | Parameters                                                    | Notes                                                                                                  |
| ---------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `list_meetings`  | `from?`, `to?`, `onlineOnly?`                                 | Defaults to the next 7 days, in this machine's time zone. Includes join URLs.                          |
| `create_meeting` | `subject`, `start`, `end`, `timeZone?`, `attendees?`, `body?` | Creates a Teams meeting and emails invitations to attendees. Times are local, e.g. `2026-12-04T14:00`. |
| `get_transcript` | `joinUrl`, `which?`                                           | Transcript as "Speaker: text" lines. Take `joinUrl` from `list_meetings`.                              |

### Escape hatch

| Tool            | Parameters                                    | Notes                                                                                                                          |
| --------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `graph_request` | `path`, `method?`, `query?`, `body?`, `beta?` | Calls any Graph endpoint with your token and returns the raw JSON, e.g. `path: "/me/joinedTeams"`. GET only in read-only mode. |

## Permissions

The sign-in asks for `.default`, which means exactly the scopes already consented for you. It never prompts
for more, so the server always starts. A tool that needs a scope you lack fails with a message naming that
scope and the command to request it.

To see where you stand, run `app-mcp-microsoft-graph status` or call `auth_status`. Both list what is unlocked, what is
not, and a single `login --scopes …` command covering everything missing.

To request more:

```sh
app-mcp-microsoft-graph login --scopes Chat.ReadWrite User.ReadBasic.All
```

If your tenant does not let users consent, the sign-in page offers to send an approval request to an admin.
Once it is approved, run `app-mcp-microsoft-graph login` again.

| Capability                                            | Scope (any one)                                                         | Admin consent |
| ----------------------------------------------------- | ----------------------------------------------------------------------- | ------------- |
| Read chats, mark read                                 | `Chat.Read`, `Chat.ReadWrite`                                           | no            |
| Send, edit, delete chat messages; react; create chats | `Chat.ReadWrite`                                                        | no            |
| List teams and channels                               | `Team.ReadBasic.All`, `Channel.ReadBasic.All` (or `Directory.Read.All`) | no            |
| Post and reply in channels                            | `ChannelMessage.Send`                                                   | no            |
| Read channel messages, search                         | `ChannelMessage.Read.All`                                               | **yes**       |
| Find people                                           | `User.ReadBasic.All`, `User.Read.All` (or `People.Read`)                | no            |
| Presence                                              | `Presence.Read.All`, `Presence.ReadWrite`                               | no            |
| List and download files                               | `Files.Read.All`, `Files.ReadWrite.All`                                 | no            |
| Send files                                            | `Files.ReadWrite.All`                                                   | no            |
| Calendar and meetings                                 | `Calendars.ReadWrite`                                                   | no            |
| Meeting transcripts                                   | `OnlineMeetingTranscript.Read.All`                                      | **yes**       |

`Chat.ReadWrite` alone covers most day-to-day use. Individual tenants can require admin approval for any
scope, whatever the table says.

## Configuration

Set these as environment variables in the MCP client's server entry (and in your shell when running the
`login` and `status` commands, so both use the same settings).

| Variable                       | Default                                | Purpose                                                |
| ------------------------------ | -------------------------------------- | ------------------------------------------------------ |
| `GRAPH_TENANT_ID`              | `organizations`                        | Pin sign-in to one tenant.                             |
| `GRAPH_CLIENT_ID`              | Graph Command Line Tools               | Use your own app registration instead.                 |
| `GRAPH_SCOPES`                 | `https://graph.microsoft.com/.default` | Scopes requested on every token.                       |
| `GRAPH_ACCOUNT`                | first cached account                   | Username to use when several accounts are cached.      |
| `GRAPH_READ_ONLY`              | off                                    | `1` removes every tool that sends or changes anything. |
| `APP_MCP_MICROSOFT_GRAPH_HOME` | `~/.app-mcp-microsoft-graph`           | Where state (and the keychain fallback file) lives.    |

## Troubleshooting

| Symptom                                                         | What to do                                                                                                                                                                  |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Not signed in to Microsoft Graph."                             | Run `app-mcp-microsoft-graph login`, or call the `login` tool.                                                                                                              |
| "The Microsoft Graph session expired or needs re-consent."      | Run `app-mcp-microsoft-graph login` again.                                                                                                                                  |
| `Graph 403 …` with "needs one of: …"                            | The scope is missing. Run the `login --scopes …` command the message gives.                                                                                                 |
| Sign-in page says "Need admin approval"                         | Submit the request on that page; sign in again after it is approved.                                                                                                        |
| Device-code sign-in is blocked                                  | Your tenant's Conditional Access forbids it. Use the browser flow (`app-mcp-microsoft-graph login`).                                                                        |
| The browser does not open                                       | The sign-in URL is printed to the terminal; open it by hand. Sign-in times out after 5 minutes.                                                                             |
| macOS asks for keychain access                                  | Allow it. Choosing "Always Allow" stops the prompt recurring.                                                                                                               |
| "OS keychain unavailable" on stderr                             | The optional keychain module did not install (for example, install scripts are disabled). The token cache falls back to an owner-only file in `~/.app-mcp-microsoft-graph`. |
| The wrong account is used                                       | Set `GRAPH_ACCOUNT` to the right username, or `app-mcp-microsoft-graph logout` and sign in again.                                                                           |
| '"X" matches several chats' (or people, teams, channels)        | Use one of the listed IDs, or a more specific name.                                                                                                                         |
| "No recent chat matches"                                        | The chat is outside your 50 most recent. Pass its ID, or use `create_chat` with the person to get it.                                                                       |
| The client shows no tools or fails to connect                   | Run `app-mcp-microsoft-graph status` in a terminal to test outside the client. If that works, check the command in the client's config.                                     |
| A desktop app reports `spawn npx ENOENT` or "command not found" | The app does not see your shell's `PATH`. Use the absolute path from `which npx` as the command.                                                                            |
| The first start times out                                       | `npx` is still downloading the package. Start it once in a terminal (`npx -y @onivoro/app-mcp-microsoft-graph status`), or install it globally.                             |
| Tools are missing                                               | `GRAPH_READ_ONLY=1` hides the 11 tools that send or change things. Some harnesses also need each tool enabled in their own tool picker.                                     |
| Works in the terminal, "Not signed in" in the harness           | The harness passes different environment variables. `GRAPH_ACCOUNT`, `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID` and `APP_MCP_MICROSOFT_GRAPH_HOME` must match between the two.    |
| A sent file cannot be opened by the recipient                   | The result includes a warning when sharing failed; share the file from OneDrive, or send it to a channel instead.                                                           |
| Slow responses or `429` errors                                  | Graph is throttling. The server retries automatically; narrow `whats_new` with `teams`.                                                                                     |

The server logs to stderr only, and your harness's MCP logs contain that output. In Claude Code,
`claude mcp list` shows connection status and `claude --debug` shows the server's stderr. Claude Desktop
writes one log file per server, reachable from **Settings → Developer**.

## What Graph cannot do

- Join or place calls, audio, video, screen sharing. You still need a Teams client for live meetings.
- Read the Activity feed or channel unread state. Chat unread state works.
- Push notifications: these need a public webhook, so `whats_new` polls instead.

## Development

This package lives in the [onivoro monorepo](https://github.com/onivoro/monorepo) at
`apps/mcp/microsoft-graph`. From the repository root:

```sh
npx nx test app-mcp-microsoft-graph     # unit tests (Jest)
npx nx build app-mcp-microsoft-graph    # what gets published, in dist/apps/mcp/microsoft-graph

# run from source, e.g. to sign in or to point an MCP client at a working copy
TS_NODE_PROJECT=apps/mcp/microsoft-graph/tsconfig.lib.json \
  npx ts-node -r tsconfig-paths/register apps/mcp/microsoft-graph/src/main.ts status
```

Built on NestJS and [`@onivoro/server-mcp`](https://github.com/onivoro/monorepo/tree/main/libs/server/mcp).
`src/main.ts` is the command; `src/index.ts` exports the Nest module and services for embedding. Tools live
in `src/lib/tools`, one class per area; the Graph client, name resolver and message shaping live in
`src/lib/graph`. stdout carries the MCP protocol only, so nothing may log there.

It is released with every other `@onivoro/*` package at the shared version, from GitHub Actions with npm
provenance; see the repository's `readme.md`.

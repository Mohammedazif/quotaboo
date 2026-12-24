# QuotaBoo

**Know what's left.**

QuotaBoo shows your Claude Code, Codex, Grok and Google Antigravity (Gemini) limits and token use, from the command line and the editor extensions. It runs on your computer and needs no account of its own.

- [Install](#install)
- [Where you see it](#where-you-see-it)
- [Dashboard](#dashboard)
- [Alerts](#alerts)
- [Use fewer tokens](#use-fewer-tokens)
- [Continue a chat](#continue-a-chat)
- [Export and import](#export-and-import)
- [Clean up](#clean-up)
- [Add-ons](#add-ons)
- [Data and privacy](#data-and-privacy)
- [Development](#development)

## Install

You need VS Code, Node.js, and at least one of Claude Code, Codex, Grok or Antigravity.

**Linux**

```bash
./install.sh
```

This installs the VS Code extension and copies the Cinnamon widget and panel icon. Run it again to update.

- **Widget:** right-click the desktop > **Add Desklets** > QuotaBoo.
- **Panel icon:** right-click the panel > **Applets** > QuotaBoo.

**Windows and macOS**

```bash
npx @vscode/vsce package --allow-missing-repository --skip-license --out quotaboo.vsix
code --install-extension quotaboo.vsix
```

Reload VS Code afterwards. A setup page opens the first time; everything on it is optional.

| | Linux | Windows and macOS |
|---|---|---|
| VS Code extension | Yes | Automated tests only, not yet tried by hand |
| Desktop widget and panel icon | Cinnamon only | No |
| Clean up | Yes | Shows files but can't delete them |

## Where you see it

- **VS Code:** the status bar, the QuotaBoo icon in the activity bar, and the dashboard.
- **Desktop:** the widget and the panel icon. Right-click either one > **Configure** to choose what it shows.

Press `Ctrl+Shift+P` (`Cmd+Shift+P` on a Mac) and type `QuotaBoo` for all commands:

| Command | What it does |
|---|---|
| Open Dashboard | Opens the full view |
| Refresh | Reads the latest numbers |
| Continue a Chat in Another Tool or Model | Starts a new chat from notes |
| Search Old Chats | Finds saved chats |
| Export Chats or Project | Saves chats and projects to one file |
| Import Chats or Project | Opens an exported file |
| Export CSV | Saves your token counts |
| Settings | Opens the settings |
| Set Up | Opens the setup page |

## Dashboard

| Tab | What's in it |
|---|---|
| **Overview** | Limits left, reset times, forecast, warnings, saving tips and current work |
| **Chats** | Open chats, usage by chat, search, export and import |
| **Folders** | Tokens, models and weekly limit for each folder |
| **Usage** | Tokens per day, usage breakdown, auto-compact savings, busy hours, weekly peaks, models, CSV and weekly picture |
| **Storage** | Disk space used by each AI, cloud storage rules and **Clean up** |
| **Settings** | Alerts, budgets, folder limits, which AIs to show, and long chats |

The buttons at the top show one AI or all of them.

## Alerts

Change or turn off any of these under **Settings > Alerts**.

| Alert | Default |
|---|---|
| Limit running low | At 80% and 95% |
| Limit has reset | On |
| Another AI has room when one runs low | On |
| Daily budget exceeded | On |
| Unused weekly limit before reset | 30% or more left |
| Free reset expiring | On |
| Reply finished | Replies over 1 minute |
| An AI needs your input | On |
| Long chat | From 200K tokens |
| Service outage | On |
| Weekly summary, saving tips and monthly plan check | On |

VS Code or the widget must be running. The reply and input alerts also need the [add-ons](#add-ons).

## Use fewer tokens

- **Auto-compact:** **Settings > Long chats** sets the size at which Claude, Codex or Grok summarizes a chat by itself. It's off by default. 200K is recommended for Claude and Codex; Grok uses a percentage of the model's maximum. Antigravity has no such setting.
- **Compact:** the link beside a long Claude or Grok chat types `/compact` in its terminal. You press Enter. In Codex and Antigravity, type `/compact` yourself.
- **Daily budget:** splits the remaining weekly limit across the days left, or uses your own percentage.
- **Folder limits:** warn, or block new prompts, when a folder uses too much of your Claude week.
- **Saving tips:** suggestions based on your last 14 days.

Compacting replaces older messages with a summary, so some detail is lost.

## Continue a chat

Start a new chat in Claude, Codex, Grok or Antigravity, with any model, from notes about the old one. The old chat doesn't change.

- **Dashboard:** click **Continue in…** beside a chat. **Change folder…** starts it somewhere else.
- **Panel icon:** click **Continue a chat**.
- **Claude Code:** type `/continue-in codex`. You can add a model, as in `/continue-in claude sonnet`.
- **Codex, Grok and Antigravity:** type `continue-in claude`, without a slash.
- **To Antigravity:** `antigravity` and `gemini` both work as its name.

Making the notes uses no tokens; the new chat uses some to read them. The notes cover recent messages, earlier requests and changed files, but not images or command output.

## Export and import

Move chats and projects to another computer in one `.tar.gz` file.

**Export:** go to **Chats > Export…**, tick the projects and chats, then choose:

| Chats | |
|---|---|
| **Full chats** | Complete chats, plus notes |
| **Short notes** | Small, and work with any AI or account |

| Project files | |
|---|---|
| **Exact copy** | Everything, including Git history, `.env` and ignored files |
| **Code only** | No Git history, ignored files, `.env` or key files |
| **No project files** | Chats only |

An exact copy leaves out folders that can be made again, such as `node_modules`, `.venv`, `.next`, and .NET `bin` and `obj`.

**Import:** click **Import…** on the other computer, tick the projects and choose where they go. Nothing is overwritten. **Open a chat** then offers:

- **Same account:** continues the full chat.
- **Different account:** continues in a copy. Account and organization rules still apply.
- **New chat from notes:** works with any account and any AI.

Antigravity chats are imported as notes only. For Grok, only messages and the title are restored on screen, not the steps between them. Sign-ins are never exported, so sign in on the other computer.

> The file isn't encrypted. Full chats and exact copies can contain passwords and keys. Import only files you trust.

## Clean up

**Storage > Clean up** lists old versions and temporary files, with their size and whether they're in use.

- Nothing is selected for you, and you confirm before anything is deleted.
- Files in use, or changed in the last hour, can't be selected.
- Saved chats, settings and projects are never listed.
- Deleted files don't go to the trash.

## Add-ons

Add these from the setup page. A backup of each changed file is saved first.

| | Claude Code | Codex | Grok | Antigravity |
|---|---|---|---|---|
| Alerts | Reply finished, needs input | Reply finished, needs approval | Reply finished, needs input | Reply finished |
| Status line | Limits, daily budget and chat size | Codex limits and chat size | Limits and chat size | Limits and chat size, in the command line only |
| Continue a chat | `/continue-in` | `continue-in` | `continue-in` | `continue-in` |
| Folder limits | Yes | No | No | No |

Files changed:

- **Claude Code:** `~/.claude/settings.json`, `~/.claude/commands/continue-in.md`
- **Codex:** `~/.codex/hooks.json`, `~/.codex/config.toml`
- **Grok:** `~/.grok/hooks/quotaboo.json`, `~/.grok/config.toml`
- **Antigravity:** `~/.gemini/config/hooks.json`, `~/.gemini/antigravity-cli/settings.json`

They work in chats started afterwards. Codex asks you to approve its hooks first. A status line you already have is kept.

To remove them, and undo auto-compact:

```bash
node claude-code/setup.js --remove
```

## Data and privacy

**Where the numbers come from**

| AI | Tokens | Limits |
|---|---|---|
| Claude | `~/.claude/projects` | Claude Code's `/usage` |
| Codex | `~/.codex/sessions` | Codex's local app server, or its logs |
| Grok | `~/.grok/sessions` | Grok's log, as of its last check |
| Antigravity | `~/.gemini/antigravity*/brain` | `agy usage` |

- Checking limits uses no tokens.
- Names and folders of Antigravity chats need a VS Code version that includes Node.js 22.13 or later.
- Tokens count this computer only. Limits cover your whole account.
- Cached tokens are left out unless you turn on **Include cached tokens**.
- Usage by chat, usage breakdown and savings are estimates, because the formula behind the limits isn't published.

**What is saved**

Everything is in `~/.local/share/quotaboo`:

| Saved | Contents |
|---|---|
| Usage | Token counts, limits, dates, and model, folder, chat and branch names |
| `config.json` | Your settings |
| `handoffs/` | Notes from **Continue in…**. Those over a week old are deleted the next time you continue a chat |
| `kept/` | Notes from Claude chats about to expire. Off by default |
| `imported/` | Notes from imported chats |

**What leaves your computer**

- Limits are checked through Claude Code, Codex and Antigravity, with your existing sign-in.
- Service status comes from the public Claude and OpenAI status pages. Nothing about you is sent.
- Chat notes go to another AI only when you choose to continue there.

Notes remove passwords and keys they recognize, but can miss some.

## Development

Plain JavaScript, with no build step.

```bash
npm test
```

| File | What it does |
|---|---|
| `collector.js` | Reads logs and limits, sends alerts, prints the data as JSON (`--csv` for CSV) |
| `insights.js` | Estimates, tips and forecasts |
| `settings.js` | Settings and their defaults |
| `compact.js` | Auto-compact |
| `handoff.js` | Notes and continuing chats |
| `search.js` | Chat search |
| `transfer.js` | Export and import |
| `storage.js`, `cleanup.js` | Disk space and clean-up |
| `platform.js` | Differences between Linux, Windows and macOS |
| `extension.js`, `media/` | VS Code extension and dashboard |
| `desklet/`, `applet/` | Cinnamon widget and panel icon |
| `antigravity.js` | Reads Antigravity's chats and limits |
| `claude-code/` | Add-ons for all four tools |
| `logo-options/` | Logo artwork |

Every push runs the tests on Linux, Windows and macOS.

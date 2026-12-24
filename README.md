# QuotaBoo

**Know what's left.**

Shows Claude Code, Codex and Grok limits and token use, from both the CLI and the editor extensions.

- **VS Code:** status bar percentages, a QuotaBoo icon in the activity bar, and `QuotaBoo: Open Dashboard`.
- **Desktop:** a Cinnamon desklet (right-click it > Configure for size, text, background and contents) and a panel icon. Both can be set to show only some tools, under Configure.
- **Export:** `QuotaBoo: Export CSV`, or `node collector.js --csv`.

Install or update with `./install.sh`. Run the tests with `npm test`.

## Alerts, forecast and reminders

Also notified: a used-up limit resetting, a good moment for a free reset (week at 85%), and a summary of last week each Monday.

A desktop notification appears when a limit reaches 80% and again at 95%, once per window. The forecast projects your average pace since the window began, or since a reset part-way through it.

Desktop notifications appear 24, 16, 4 and 1 hours before a free reset expires. They need the widget or VS Code to be running. After using a reset, click **I used it** in the dashboard to stop them.

More alerts: a very long chat (200K tokens), Claude finishing a reply that took over a minute, Claude needing an answer, Claude or Codex being down, a day going over its budget, and a week that is about to reset with 30% or more unused.

Every alert, and the numbers in it, can be changed under **Settings** in the dashboard, or with `QuotaBoo: Settings`. The choices are saved in `config.json` in the data folder and apply everywhere. **Popup size** there has a compact version for the status bar and panel popups. **Show less** and **Show more** in the panel popup change it too.

## Saving your limit

- **Where it went:** use by chat length, effort, skill or connector, and git branch. Estimated from token types, because the formula behind the limits isn't published.
- **Daily budget:** what was left when the day began, shared evenly until the reset, or your own percentage per day.
- **Folder limits:** open a folder in the dashboard and choose **Set weekly limit**. It can warn, or stop new prompts there in Claude Code. A reply that is already running is never cut off.

## Compacting a chat

**Compact** beside a long Claude session opens its terminal with `/compact` typed in. Press Enter, and Claude Code replaces the chat's history with a summary. That reads the whole chat once more, and every reply after it is lighter. QuotaBoo never presses Enter itself. Codex has `/compact` too: type it in the chat.

## Continuing a chat somewhere else

**Continue in…** beside a session, or `QuotaBoo: Continue a Chat in Another Tool or Model`, opens a new chat in Claude, Codex or Grok with the model you pick, in the same folder. The old chat is not changed.

Two more ways: **Continue a chat** in the panel icon's popup, which needs no VS Code, and typing `/continue-in codex` (or `claude`, `grok`, with a model name after it if you like) in a Claude Code chat. That command is answered by QuotaBoo's hook before it reaches Claude, so it uses no tokens. The new chat opens in the same VS Code window if you typed it there, and in a terminal window otherwise.

The new chat starts from notes, not the full history: the last request and reply, recent exchanges, files changed, earlier requests and the last summary the chat made. They are put together on this computer from the chat's log, without using tokens. Images and command output are left out, and things that look like passwords or keys are removed, though that cannot catch everything. The new chat reads the notes, so their text goes to the company behind the tool you pick.

Notes are kept in `handoffs` in the data folder, readable only by you. Those older than a week are deleted the next time you continue a chat.

## Inside Claude Code

`install.sh` adds four hooks and a status line to `~/.claude/settings.json`, after saving a copy of it in the data folder. It also adds `~/.claude/commands/continue-in.md`. They work in sessions started afterwards. Undo with `node claude-code/setup.js --remove`.

## Inside Codex

If Codex is installed, `install.sh` also adds three hooks to `~/.codex/hooks.json`, and a status line to `~/.codex/config.toml` unless you already chose one. A copy of a changed file is saved in the data folder first. Codex runs new hooks only after you approve them: it shows **Hooks need review** the next time it starts, or use `/hooks`.

- **Alerts:** a finished reply, and an approval Codex is waiting for.
- **`continue-in claude`:** typed without a slash, because Codex refuses commands it doesn't know. It uses no tokens. `continue-in` alone lists the choices.
- **Status line:** Codex's own readings of the chat size, 5-hour limit and weekly limit. It can't show text from other programs, so Claude's limits and the daily budget aren't there.

Folder limits don't apply to Codex, because they are a share of your Claude week. `node claude-code/setup.js --remove` undoes this part too.

## Shorten chats automatically

Every reply carries the whole chat with it, so long chats use up limits faster. Under **Settings > Long chats** you can choose the size at which Claude Code or Codex replaces a chat's history with a summary by itself.

- It is off until you choose a size, and applies to chats you start or resume afterwards.
- Claude takes 100K to 1000K and begins about 33K before the size you set. Codex takes 50K to 1000K.
- QuotaBoo writes the tool's own setting: `autoCompactWindow` in `~/.claude/settings.json`, or `model_auto_compact_token_limit` in `~/.codex/config.toml`. It saves a copy of the file first. **As set in Claude** or **As set in Codex** puts back what was there before, and so does `setup.js --remove`.

## Switching, costs and saving tips

- **Switch alert:** when a limit reaches your second alert level (95%) and another AI has at least 20% left, VS Code offers **Continue in …**. Notes go to the other company only if you click it.
- **Cost per chat:** the Chats tab shows how much of your week each chat took, closed ones and subagents included. This is an estimate.
- **Ways to use less:** tips from your last 14 days, on Overview and once a week.
- **Best time to start** and the **plan check** are in the Usage tab. The plan check needs four finished weeks.
- **Weekly picture:** in the Usage tab. It shows totals only, without folder or chat names.

## Searching old chats

**Chats > Search chats** looks through your requests, the replies and chat names in Claude, Codex and Grok. Newest chats show first, as they are found. No copy or index is kept. **Keep notes of old Claude chats** (off by default) saves short notes, with parts of what was said, in `~/.local/share/quotaboo/kept` before Claude Code deletes a chat. Those notes are never deleted automatically.

## Export and import

- **Export…** (Chats) saves one or more projects, or all of them, as one `.tar.gz`, with every chat that worked in them: full chats, or short notes. A folder or a search result can also be exported alone. For the project files, choose:
  - **Exact copy:** everything, with Git history, `.env`, ignored files, empty folders and links inside the project. Only folders that can be made again are left out: `node_modules`, `.venv`, `.next`, `__pycache__`, `.gradle`, .NET `bin`/`obj`, Rust and Maven `target`, `Pods` and similar.
  - **Code only:** without Git history, ignored files, `.env` and key files.
  - **No project files**
- **Import…** opens that file on any computer with QuotaBoo. Full Claude and Codex chats are added to those tools, so `/resume` in the project's folder shows them. A chat that is already there gets a new ID; nothing is overwritten. **Open a chat** then offers **Same account**, **Different account** (a copy, through the tool's own fork option) and **New chat from notes** (any account, any AI). QuotaBoo never changes the record of which account a chat belongs to.
- Short notes, and Grok chats, are kept in `~/.local/share/quotaboo/imported` and continue in a new chat with any AI. They show up in Search chats.
- Imported history is not counted as usage. Project files go into new folders; a name that is taken gets a number. You can import only some of the projects.
- **Another folder:** choose **Change folder…** in **Continue in…**.
- Notes remove known password formats but can miss some. Full chats are saved as they are. Check a file before you share it, and import only files you trust.

## Windows and macOS

The VS Code extension is written for all three systems. The desktop widget and panel icon need Linux with Cinnamon. On Windows and macOS:

- **Clean up** can't tell what is in use, so it deletes nothing.
- Codex chats count as open when they were used in the last 30 minutes.
- Alerts inside Claude Code and Codex need Node.js. On Windows, new chats open in PowerShell.

`install.sh` is for Linux. Elsewhere, package the extension with `npx @vscode/vsce package --allow-missing-repository --skip-license` and install the `.vsix` file. A setup page opens the first time and asks before it changes any settings of Claude Code or Codex.

## The dashboard

- **Overview:** what is left of each limit, everything that needs attention in one list, the limits in detail and the chats that are working now.
- **Chats:** open chats, their size, and **Compact** or **Continue in…** for each.
- **Folders:** tokens per folder. Click one for its days, models and weekly limit.
- **Usage:** tokens per day, what used them up, busy hours, auto-compact savings, weekly peaks and models. **Export CSV** is here.
- **Storage:** disk space, cloud rules and **Clean up…**.
- **Settings:** alerts, budgets, folder limits, popup size and long chats.

The buttons at the top show one AI or all of them, on every tab except Settings.

## Storage

The dashboard shows how much of your disk Claude, Codex and Grok use: temporary files, saved chats, the programs, old versions left behind by updates, and everything else. It is measured at most every ten minutes, or when you press **Refresh**. Only file sizes are read.

For the cloud it shows how long each company says it keeps your data and where to look. The size isn't available: Claude shows none, and ChatGPT shows it only on its own **Settings > Storage** page.

## Clean up

**Storage > Clean up…** lists old versions and temporary files. Each line shows what it is, its size and whether it is in use. Click a name to see where it is and what is inside. Nothing is ticked for you, and you confirm the list before anything is deleted. Deleted files don't go to the trash.

- **In use** means a chat it belongs to is open, a running program uses it, or a VS Code window was opened before the update and may still run the old version. Those can't be ticked. This is checked again right before deleting.
- Temporary files that changed in the last hour are kept too.
- Saved chats, settings and projects are never listed. Neither are leftovers under 1 MB, nor data the tools would download again.
- Claude doesn't record which chat a temporary folder belongs to, so QuotaBoo picks the chat that mentions it most.

## Where the numbers come from

| Tool | Tokens | Limits |
|---|---|---|
| Claude | `~/.claude/projects` | `claude -p "/usage"`, at most every 5 minutes; uses no tokens |
| Codex | `~/.codex/sessions` | Codex's local app server (`account/rateLimits/read`), at most every 5 minutes; uses no tokens. Its logs, when newer |
| Grok | `~/.grok/sessions/**/usage.json` | Grok's own log, as of its last check |

Token counts exclude cached input unless you turn on "Include cached tokens".
Only this computer's sessions are counted; limits cover the whole account.
Folders are grouped by project: subfolders count toward the project they are in. "Working now" means a reply in the last 10 minutes.
Daily totals and folder paths are kept in `~/.local/share/quotaboo`. Names of open sessions, as shown by the tools themselves, are kept in `latest.json` until the next refresh. Git branch, skill and connector names are kept for 35 days. Apart from the notes made by **Continue in…**, no prompts, replies or login tokens are stored. The only web requests of its own are to the public status pages of Claude and OpenAI, and they carry nothing about you.

Codex's plan end date is read from its login file; only the date is used. Claude and Grok don't report one, so set it from the dashboard. Credits and free resets are shown where the tool reports them, and never spent. Claude's limited-time offers come from the notices Claude Code downloads; it doesn't say whether a free reset was already used.

<p align="center"><img src="media/logo.png" alt="QuotaBoo logo" width="112"></p>
<h1 align="center">QuotaBoo</h1>
<p align="center"><b>Know what's left.</b></p>

QuotaBoo shows your Claude Code, Codex, Grok and Google Antigravity (Gemini) limits and token use, from the command line and the editor extensions. It runs on your computer and needs no account of its own.

- [Install](#install)
- [Where you see it](#where-you-see-it)
- [Dashboard](#dashboard)
- [Plan your work](#plan-your-work)
- [Alerts](#alerts)
- [Use fewer tokens](#use-fewer-tokens)
- [Continue a chat](#continue-a-chat)
- [Close old chats](#close-old-chats)
- [Reopen chats after VS Code closes](#reopen-chats-after-vs-code-closes)
- [Export and import](#export-and-import)
- [Clean up](#clean-up)
- [Phone access](#phone-access)
- [Desktop app](#desktop-app)
- [Desktop monitor](#desktop-monitor)
- [Add-ons](#add-ons)
- [Data and privacy](#data-and-privacy)
- [Development](#development)

## Install

You need VS Code, Node.js, and at least one of Claude Code, Codex, Grok or Antigravity. Without VS Code, use the [desktop app](#desktop-app).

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

Reload VS Code afterwards. The first time, QuotaBoo opens by itself and reads all your logs, which can take up to a minute. Then a welcome page appears; everything on it is optional.

Later, the last numbers show at once and refresh in the background.

| | Linux | Windows and macOS |
|---|---|---|
| VS Code extension | Yes | Automated tests only, not yet tried by hand |
| Desktop app | Yes | Automated tests only, not yet tried by hand |
| Desktop widget and panel icon | Cinnamon only | No |
| Clean up | Yes | Shows files but can't delete them |

## Where you see it

- **VS Code:** the status bar, the QuotaBoo icon in the activity bar, and the dashboard.
- **Widget and panel icon (Cinnamon):** right-click either one > **Configure** to choose what it shows.
- **[Desktop app](#desktop-app):** the same dashboard in its own window, without VS Code.
- **[Desktop monitor](#desktop-monitor):** a small window with what's left in each AI.

Press `Ctrl+Shift+P` (`Cmd+Shift+P` on a Mac) and type `QuotaBoo` for all commands:

| Command | What it does |
|---|---|
| Open Dashboard | Opens the full view |
| Refresh | Reads the latest numbers |
| Open Desktop Monitor | Opens the small window |
| Open Shared Terminal | Opens a terminal that your phone can use too, using tmux on Linux and macOS or psmux on Windows. See [Phone access](#phone-access) |
| Toggle Privacy Mode | Hides or shows names, for example before you share your screen |
| Continue a Chat in Another Tool or Model | Starts a new chat from notes |
| Search Old Chats | Finds saved chats |
| Export Chats or Project | Saves chats and projects to one file |
| Import Chats or Project | Opens an exported file |
| Back Up Now | Makes a backup, or sets backups up the first time |
| Reopen Closed Chats | Opens chats again that closed with VS Code |
| Export CSV | Saves your token counts |
| Settings | Opens the settings |
| Set Up | Opens the setup page |

## Dashboard

| Tab | What's in it |
|---|---|
| **Overview** | Limits left and how long they last, reset times, forecast, warnings, saving tips and current work |
| **Planner** | The best AI to use now, all resets, reserves and subscriptions |
| **Sessions** | Open chats as they work, edit conflicts, chats that closed with VS Code, handoffs between AIs, and recovery |
| **Focus** | Only the project that is open in this window, also if you opened one of its subfolders |
| **Chats** | Open chats, usage by chat, chat efficiency, search, export and import |
| **Folders** | Tokens, models and limit for each folder |
| **Usage** | Tokens per day, usage breakdown, auto-compact savings, busy hours, weekly peaks, models, CSV and weekly picture |
| **Storage** | Disk space used by each AI, cloud storage rules and **Clean up** |
| **Alerts** | Earlier alerts, snooze and quiet hours |
| **Settings** | In four parts: accounts and budgets, alerts, chats, and general |

The buttons at the top show one AI or all of them. The shield hides names, see [Privacy mode](#privacy-mode). Point at an icon to see what it does.

**How much is left:** plans differ. Some have a 5-hour limit, some a weekly or monthly one, some both, and QuotaBoo shows the ones yours has. A percentage alone says little, because 90% of a small plan can be less than 30% of a big one. So QuotaBoo also estimates how long the rest lasts at your usual pace, such as *about 4 h of work*. It measures this from your own use, for each AI and plan. *No estimate yet* means it needs a little more use.

**Working now:** folders where an AI is replying at this moment, and those used in the last 10 minutes.

## Plan your work

The **Planner** tab helps you pick an AI and make your limits last.

- **Best AI to use now:** choose *Quick fix*, *Coding* or *Large refactor*. A quick fix favours free plans and limits that reset soon. Longer work favours the AI that lasts longest.
- **Work planner:** whether what's left is likely enough for 4 or 8 hours, and when to change to another AI.
- **Quota calendar:** the next resets of all AIs, in order.
- **Reserve quota:** sets a part of an AI's limits aside, such as 20% of Claude. You get an alert when only the reserve is left, and new prompts can be blocked from then on. Blocking needs the [add-on](#add-ons) and a reading less than an hour old.
- **Subscriptions:** adds up the prices you enter, and counts the days to the next renewal.

These are estimates from your usual pace. An AI at its limit or reserve counts again after its reset. One with less than 15 minutes left isn't suggested. A reading counts for an hour, or until you use that AI again; without one, the AI is listed as unknown.

## Alerts

Change or turn off any of these under **Settings > Alerts**.

Limit alerts show how much you have left, how long until the reset and the exact reset time. If one reading triggers several quota warnings for the same account, they arrive together, with the most urgent first.

In **Alerts**, each message has a priority label and a matching Buddy expression. **Open chat** shows the terminal that has the chat, also when several chats are open in one folder. A chat in a shared terminal that no window shows opens in a new tab. **View usage** opens the usage report. **Switch to** appears when a suggested AI still has room and there's a recent chat to continue. You can review the notes before sending them. On Linux, desktops that support notification actions can also show buttons in the popup while the app or VS Code is running.

| Alert | Default |
|---|---|
| Limit running low | At 80% and 95% |
| Limit has reset, with the number of chats that stopped at it | On |
| Another AI has room when one runs low | On |
| Daily budget exceeded | On |
| Unused weekly limit before reset | 30% or more left |
| Free reset expiring | On |
| Reply finished | Replies over 1 minute |
| An AI needs your input | On |
| Long chat | From 200K tokens |
| Possible edit conflict: two working chats changed the same file | On |
| Stalled reply: it runs for over 20 minutes, or calls keep failing (a silent reply of over 10 minutes needs the [add-on](#add-ons), except in Claude Code) | On |
| Unexpected usage: a fast jump, or use without activity on this computer | Off |
| Reserve reached | When you set a reserve |
| Service outage | On |
| Backup failed | When you set up backups |
| Weekly summary, saving tips and monthly plan check | On |

VS Code, the desktop app or the widget must be running. Reply alerts also need the [add-ons](#add-ons), and so do input alerts, except for Antigravity.

On Linux and Windows, notifications don't pile up: a chat has one at a time, and it goes when you use that chat again, or after an hour. A question stays until you answer it.

The **Alerts** tab lists the last 100 alerts from the last 30 days. You can also snooze alerts there, or set quiet hours. Muted alerts only go to the list and aren't shown later. The same start and end hour mutes the whole day.

## Use fewer tokens

- **Auto-compact:** **Settings > Chats > Long chats** sets the size at which an AI summarizes a chat by itself. It's off by default. About 200K tokens is recommended; Grok uses a percentage of the model's maximum. In Antigravity it only works for `agy` in a terminal.
- **Compact:** the link beside a long Claude, Grok or Antigravity chat types `/compact` in its terminal. You press Enter. In Codex and in side panels, type `/compact` yourself.
- **Daily budget:** splits the remaining weekly or monthly limit across the days left, or uses your own percentage.
- **Folder limits:** warn, or block new prompts, when a folder uses too much of an AI's weekly or monthly limit. Each AI has its own.
- **Saving tips:** suggestions based on your last 14 days.
- **Chat efficiency:** the **Chats** tab scores each chat and names what wastes tokens: files read again within 5 minutes, very long results, failed calls and fast-growing chats. A score needs at least 10 tool calls. Antigravity shortens long results in its log, so those aren't counted.
- **Project notes:** **Folders**, a folder, then **Create project notes** writes a short overview of a project: folders, main files, scripts and README headings. Give it to a new chat, so the AI doesn't have to look around first. Files that look private are left out.

Compacting replaces older messages with a summary, so some detail is lost.

## Continue a chat

Start a new chat in Claude, Codex, Grok or Antigravity, with any model, from notes about the old one. The old chat doesn't change.

- **Dashboard:** click **Continue in…** beside a chat. **Change folder…** starts it somewhere else. You see the notes and their size first, and can change them or cancel.
- **Panel icon:** click **Continue a chat**.
- **Claude Code:** type `/continue-in codex`. You can add a model, as in `/continue-in claude sonnet`.
- **Codex, Grok and Antigravity:** type `continue-in claude`, without a slash.
- **To Antigravity:** `antigravity` and `gemini` both work as its name.

The panel icon and the typed commands start the new chat at once, without showing the notes first.

**After a crash:** turn on **Sessions > Save checkpoints** to keep recent messages of your chats for 7 days. **Review and resume** then starts a new chat from them. It's off by default, and turning it off deletes the saved checkpoints.

Making the notes uses no tokens; the new chat uses some to read them. The notes cover recent messages, earlier requests and changed files, but not images or command output.

## Close old chats

Open chats take memory, also when you no longer use them. **Needs attention** says when some of them can be closed: *3 chats not used for a day, 1 continued in a new chat.*

- **Review** lists them with a tick. Untick what you need, then click **Close**. **Keep all** leaves them open, and they aren't suggested again until you have used them.
- **After you continue a chat in another one**, QuotaBoo asks whether to close the old one.
- **On the phone** with full access, the same list is under **Terminals**.
- Under **Settings > Chats > Suggest closing after** you can choose 1, 3 or 7 days, or turn this off.

Good to know:

- QuotaBoo never closes a chat by itself. One that is working or waiting for you isn't suggested.
- The chats are kept, and you can open them again from **Chats**. Text that you typed but didn't send is lost.
- The terminal closes too, in VS Code, tmux or psmux. If something else runs in it, only the chat ends. In another terminal program, only the chat ends on Linux, and on Windows and macOS you close it by hand.
- A chat that started a command which still runs has a note and no tick, because that command may stop with it. Only Linux shows this.
- Chats in side panels aren't suggested, and neither are Codex chats when QuotaBoo can't tell which terminal they are in.

## Reopen chats after VS Code closes

QuotaBoo remembers which chats were open in your VS Code terminals and side panels when the window closed, crashed or the computer shut down.

The next time you open the project, it asks: *3 chats were open when this window closed.*

- **Reopen all** or **Choose…** opens the full chats, each in its own folder. A chat goes back into its old terminal tab if VS Code restored it and it's empty.
- **Shared terminals** reconnect to the same running chat. If the computer restarted and the pane is gone, QuotaBoo resumes the saved chat in a new shared terminal. This works for chats seen in VS Code on QuotaBoo’s own tmux or psmux server (`-L quotaboo`). On Windows, open the desktop app once to set up psmux.
- **Not now** keeps them in the **Sessions** tab for 7 days. Chats from other projects are listed there too.
- Nothing is sent to the AI. If a reply was cut off, type `continue`.

Under **Settings > Chats > When VS Code closes** you can reopen chats without being asked, or turn this off. **Ask before closing** makes VS Code warn you first when something still runs in a terminal.

Good to know:

- Chats that you closed yourself aren't offered. If you closed one less than about two minutes before VS Code, it can still be.
- A chat you started less than a minute before a crash can be missing.
- Commands and servers that an AI was running don't come back, and options you typed when you started it aren't repeated.
- **Side panels:** Claude and Codex chats open as editor tabs, and Antigravity's in its side panel. That one shows a single chat, so the others stay in the **Sessions** tab. If the AI's extension is missing, the chat opens in a terminal.
- **Already back:** VS Code and the AIs restore some chats themselves. QuotaBoo gives them 10 seconds, then only offers the rest.
- **Windows and macOS:** Codex, Antigravity and Grok 2 chats need the [add-on](#add-ons), which notes where a chat runs when you send a message. On Windows that is when the first reply ends. Side panel chats of Codex and Antigravity count as open for 30 minutes after their last use.
- **Codex's background program:** where Codex runs its terminal chats in one shared program, Windows and macOS can't tell which terminal a chat is in, so those aren't included.
- The desktop app opens chats in your system's terminal, which stays open without it.

## Continue after a limit resets

When a limit runs out in the middle of a task, the chat stops. Once the limit has reset, QuotaBoo asks: *Codex is back. 2 chats stopped at the limit.*

- **Continue all** or **Choose…** sends the message `continue` to open Claude and Codex chats in terminals. You can also do it later, in **Needs attention** or the **Sessions** tab.
- **Side panels:** only you can type there, so QuotaBoo opens the chat if it can.
- **Half-typed messages** aren't sent with it. Claude sets yours aside and brings it back, and Codex takes the message without touching it.
- **Claude often continues by itself** in an open terminal. Those chats are left alone, unless they still haven't continued 10 minutes after the reset.

Under **Settings > Chats > When a limit resets** you can choose **Automatically** or **Off**. Automatically is off by default, because a long chat can use up the new limit while you're away. It only sends within an hour of the reset, and at most three times a day for each chat. Otherwise it asks.

Good to know:

- A chat must still be open. A closed one can be opened from the **Chats** tab.
- Codex needs a version with `codex queue`. With an older one, QuotaBoo asks you to type it yourself.
- If you changed Claude's shortcut for `Ctrl+S`, a half-typed message can be sent together with `continue`.
- Chats that stopped more than a day before are left out, counted from the reset.
- Grok and Antigravity aren't included: no record of a used-up limit was found in their logs.

## Export and import

Move chats and projects to another computer in one file. You can protect it with a password.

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

An exact copy leaves out folders that can be made again, such as `node_modules`, `.venv`, `.next`, and .NET `bin` and `obj`. It also leaves out QuotaBoo's own backups.

Then you can set a password of at least 10 characters, or leave it empty:

- **With a password:** a `.quotaboo` file. Everything in it is encrypted, chat and file names too. QuotaBoo doesn't save the password, so **without it nobody can open the file**.
- **Without:** an ordinary `.tar.gz` that any archive program opens.

**Import:** click **Import…** on the other computer, tick the projects and choose where they go. Nothing is overwritten. **Open a chat** then offers:

- **Same account:** continues the full chat.
- **Different account:** continues in a copy. Account and organization rules still apply.
- **New chat from notes:** works with any account and any AI.

Full Antigravity chats open with `agy` in a terminal, and can't be continued in a copy. For Grok, only messages and the title are restored on screen, not the steps between them. Sign-ins are never exported, so sign in on the other computer.

> Full chats and exact copies can contain passwords and keys, so set a password before you store or send such a file. Import only files you trust.

### Scheduled backups

Off by default. Under **Settings > General > Backups**, click **Set up backups…** and choose a folder and a password. Then choose how often, how many to keep, and whether project files are included.

- **What is saved:** all your full chats and notes, and project files if you want. Each backup is complete, so the settings show how much space they need together.
- **When:** every day or week, while VS Code or the desktop app is open. A missed one is made the next time you open either.
- **Password:** QuotaBoo keeps only what it needs to lock new backups, not to open them. **Without the password, nobody can open a backup.** A new password applies to new backups.
- **Old backups:** the oldest is deleted only after the new one was read back in full. QuotaBoo deletes only backups it made itself, in the folder that is set now.
- **If it fails**, such as when a drive isn't connected, you get an alert once a day and it tries again every hour.

To restore, click **Import…** and choose the backup.

## Several accounts

Use more than one account of Claude, Codex or Grok on this computer, such as work and personal. Each stays signed in, so you don't have to sign out and in.

1. Go to **Settings > Accounts > Add account…**, choose the AI and enter a name.
2. Choose **Sign in to another account**. The AI's own sign-in opens in a terminal. QuotaBoo doesn't see what you enter there.
3. Click **New chat** beside the account to use it, or run **QuotaBoo: Start a New Chat**.

Each account has its own card, limits, alerts, budget, folder limits and tokens. **Continue in…** lists them separately, and a chat always opens again in its own account.

- **What an account is:** a folder, such as `~/.claude-work`, with its own sign-in, chats and settings. A new one starts with the AI's usual settings, without your own instructions, skills or connectors.
- **You already have one:** choose **Use a folder I already have…**. That's the folder you set as `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `GROK_HOME`.
- **Alerts and status line:** add them to each account under **Settings > General > Open setup**. They use that account's own limits, reserve and folder limits.
- **In a chat:** `/continue-in claude work` continues in the account named "Work". Without a name, a Claude chat stays in its own account, and one from another AI goes to your first Claude account.
- **Widget, panel icon and monitor** show every account. To hide one, click the eye beside it under **Settings > Accounts**.
- **Exports and backups** include the chats of all your accounts, but not their names, folders or sign-ins. On this computer, imported chats go back into their own account. On another one, they go into the first account of that AI.
- **Several computers:** usage is added up per AI, and limits are matched per account.
- **⋯** beside an account has **Rename**, **Set as default**, **Pin** and **Remove**. A pinned account stays at the top of its AI, however the accounts are sorted. The default account is the one in the status bar.
- **Order:** click the pencil at the top of **Accounts**, then use the arrows or **Sort accounts**. It works the same on the phone.
- **Remove** takes an account out of QuotaBoo only. The folder stays, with its sign-in and chats. Add it again to get its totals back.
- **Side panels** in VS Code use the usual account. For another one, open a chat in a terminal.
- **Antigravity** can only stay signed in to one account.

QuotaBoo never switches accounts for you, and doesn't suggest another account of the same AI when one runs out. OpenAI's terms forbid getting around its limits. It also never suggests an AI that is hidden under **Settings > Accounts**, or one you haven't used for 30 days.

## Several computers

Off by default. Adds up your usage from all your computers, through a folder you already sync, such as Dropbox or Syncthing. There is no server and no new account.

On each computer, go to **Settings > General > Several computers > Set up sharing…**, choose the same folder and give the computer a name. The **Usage** tab then shows all computers together, or only this one.

- **What is shared:** tokens per day and model for each AI, your plan names, latest limits, and the name you gave the computer. Never messages, or names of chats, folders or projects. The file isn't encrypted.
- **Limits:** a newer reading from another computer is used when plan and reset time show that it is the same account.
- **Unexpected usage:** use on your other computers counts as an explanation.
- **Stop sharing** deletes this computer's file from the folder.

If you sync the AIs' own folders, such as `~/.claude`, the same chats count once on each computer.

## Clean up

**Storage > Clean up** lists old versions and temporary files, with their size and whether they're in use.

- Nothing is selected for you, and you confirm before anything is deleted.
- Files in use, or changed in the last hour, can't be selected.
- Saved chats, settings and projects are never listed.
- Deleted files don't go to the trash.

## Phone access

See your limits and chats on your iPhone or Android phone, and type in shared terminals, while the phone and the computer are on the same network, by Wi-Fi or cable, or from anywhere [with Tailscale](#away-from-home). This is part of the [desktop app](#desktop-app), and off until you turn it on.

**What it needs comes with the app:** [mkcert](https://github.com/FiloSottile/mkcert) makes the certificate for a safe connection. For terminals on the phone, the Windows installer has [psmux](https://github.com/psmux/psmux), and the `.deb` installs `tmux` along with it. Only on macOS and with the AppImage you install `tmux` yourself, for example with `brew install tmux`. Everything else works without it.

If Windows asks whether QuotaBoo may use your private networks, allow it.

1. In the app, choose **Phone** at the top of the dashboard, or **Use on your phone…** in the tray menu. Then **Turn on**.
2. Scan the code with the phone's camera, and follow the steps it shows. They install a certificate, only once. The phone then opens QuotaBoo by itself.
3. If the phone and the app show the same number, choose what the phone may do.

| Choice | The phone can |
|---|---|
| **Allow full access** | See the dashboard, read and search chats, and run commands on this computer as you |
| **Allow only the dashboard** | See limits, usage, and the names of chats and projects |

- **The certificate is optional.** Without it, choose **Skip this step** and scan the next code. The browser then warns that the connection is not private. On your own network you can go on: **Show Details > visit this website** on an iPhone, **Advanced > Proceed** on Android. The app icon needs the certificate.
- **Installing it:** on an iPhone, downloading isn't enough. Install it under **Settings > General > VPN & Device Management**, then turn it on under **Settings > General > About > Certificate Trust Settings**, at the very bottom. On Android, search the settings for **CA certificate**.
- **After that** the phone connects by itself whenever phone access is on. Turning it off is a pause. **Remove** ends a phone's access, and one that isn't used for 30 days is forgotten.
- On the computer, open **Phone** and choose **Rename** beside a phone. The name stays in QuotaBoo across reconnects. Clear the field to restore the original name.
- **Continue a chat on the phone:** open it there and tap **Continue here**. Other programs can't type into a terminal that is already open, so the chat ends there and opens again in a shared terminal, with everything that was said. That works once it has finished its reply, and tasks it runs in the background end.
- **Read a chat as text:** the page icon at the top of a shared terminal shows the chat's last 20 messages as normal text, with tables that fit the phone.
- With full access, tap the **microphone** in a shared AI terminal or next to **Reply in terminal**. Tap **Talk**, review the transcript and tap **Send**. **Read answers aloud** speaks new answers as soon as they are ready, and **Talk** interrupts that. It says so when the AI stopped with an error. You can tap **Talk** while the AI still works. Check approval prompts in the terminal.
- Use trusted HTTPS for microphone access. If your browser lacks speech recognition, use your keyboard’s microphone. Browser speech services may process audio or replies online. For local transcription, start the desktop app with `QUOTABOO_WHISPER_BIN` and `QUOTABOO_WHISPER_MODEL` set to the absolute paths of your installed whisper.cpp CLI and model. This optional mode sends up to 45 seconds of audio to the selected computer and saves no recording.
- **Send a photo or file:** tap **+** next to the message, then **Photo or file** or **Paste a picture**. The computer keeps a copy for 30 days in `~/.local/share/quotaboo/from-phone`, and its place is typed into the terminal, where the AI can open it. Up to 25 MB each. Photos are made smaller and lose the place where they were taken.
  - In VS Code, the same terminal tab then shows the shared terminal, if the QuotaBoo extension is installed there. Any other terminal shows the command to open it.
  - Codex stays open on the computer too. A chat in a side panel is continued in a copy.
  - On Windows and macOS it's always a copy, with everything that was said, and the chat on the computer stays open. Antigravity can't make a copy, so close its chat on the computer first.
- **Terminals:** start one on the phone, with **New shared terminal…** on the Phone page, or with `tmux -L quotaboo new-session` (on Windows with `psmux`, if you installed that yourself). Close it on the phone or on the Phone page. While you look at one on the phone, it has the phone's width, so lines aren't cut in the middle. It gets the computer's width back when you type there, or when you leave it on the phone. Swipe down to read earlier lines in Claude, Codex, Grok or Antigravity. Swipe up to return to the latest output.
- **AIs:** tap the computer's name on the phone to turn an AI on or off. It's the same setting as on the computer.
- **On your phone's home screen:** in Safari, choose **Share > Add to Home Screen**. In Chrome, open the menu **⋮** and choose **Add to Home screen**. The icon is connected already if you add it within a week after opening QuotaBoo in the browser. If it isn't, tap **Connect** in it and allow the phone on the computer. **Scan code** in it reads the code of the Phone page: the iPhone's own camera always opens Safari, not the icon.
- **Alerts on the phone:** turn them on under **Alerts** on the phone, on an iPhone in the app from the home screen. Then a finished reply or a question also reaches a phone that doesn't have QuotaBoo open. Phones only take these through the service of their maker, such as Apple, so they need the internet. Their text is encrypted for your phone.
- **Closing QuotaBoo's window** doesn't end it. The tray menu says when it's on. If you leave it on, it's on again when QuotaBoo starts. With **Start with the computer** in Settings, QuotaBoo starts in the tray when you sign in.
- **Another network:** Phone is paused there until you turn it on there too. So it never goes on by itself in a café. Phones connected to Tailscale can still use it.
- **Privacy mode** pauses the phone, and its alerts.
- **The same phone twice in the list?** Each icon, and each browser, has its own secret key, and that's how the computer knows it, not by its name. So two icons on one phone count as two. QuotaBoo asks whether they are the same phone, and then shows it once. **Remove** ends both.
- **Several networks:** QuotaBoo takes the one with a router, not the ones of VirtualBox or VMware. If it's the wrong one, pick another at the bottom of the Phone page.
- **It can't connect?** Keep the computer awake, and use the same network, not a guest network. A firewall must allow ports 4390 to 4396.
- **The certificate** lets the phone trust whatever this computer signs. Its key stays in `~/.config/quotaboo/wifi/authority`. Never share that folder, and remove the certificate from the phone when you stop using this.

### Several computers

One icon on the phone can show all your computers. Your phone stays connected to one of them, the main computer, and that one passes everything on to the others.

1. Install the app on the other computer too, open **Phone** there and turn it on.
2. On the phone, tap the computer's name at the top and choose **Add a computer**. You can also do it on the main computer, under **Phone**. If the other one isn't found, type its address. It's at the bottom of the Phone page there.
3. Both show a number. If it's the same, choose **Yes, both ways** or **Yes, one way** where you started, and allow it on the other computer.
4. On the phone, tap the computer's name at the top and choose one.

- **Limits, chats, terminals, usage and files** then come from the computer you chose. Its name is at the top, also above a terminal.
- **Alerts** come from all of them, with the computer's name.
- **If the main computer is off,** the phone goes straight to the others by itself, with the same icon. Open the app once while both are on, so it learns the way. This needs the [certificate](#phone-access) on the phone. The others then send their alerts themselves, for up to 30 days after the main computer was last on. If you're away from home, **Away from home** has to be on on the other computer as well.
- **If another one is off,** the phone says so and gets it back by itself.
- **One way or both ways:** one way, your phones use the other computer. Both ways, phones connected to the other computer can use this one too, with full access. For that, the other one has to allow full access as well. You can give or take this later under **Phone**, with **Its phones here**, without adding the computer again. Both computers need the same version of QuotaBoo.
- **Access:** a phone that may only see the dashboard gets no terminal on any computer. A phone with full access can use the others as far as they allow the main computer. You can change or remove that on the other computer under **Phone**.
- **Adding or removing one from the phone** needs full access. To remove one, tap the computer's name at the top and choose **Remove a computer**. Nothing on it is deleted.
- **Linux, Windows and macOS** can be mixed.
- **On another network?** Turn on **Away from home** there, see below, and type its Tailscale IP address. The main computer needs Tailscale too.

### Away from home

With [Tailscale](https://tailscale.com/download), your computer and your phone are in one private network, called a tailnet, wherever they are, also when the phone is on mobile data. QuotaBoo doesn't include it, and isn't made by or connected with Tailscale Inc. Tailscale's free plan is for personal use only.

1. Install Tailscale on the computer and on the phone, and log in to the same Tailscale account on both.
2. In the app, open **Phone** and turn on **Away from home**.
3. Is the phone connected already? Then open QuotaBoo on it once at home, so it learns the other address. A new phone scans the code instead, after you connected it in the Tailscale app.
4. When you're away, connect Tailscale on the phone and open the same icon.

- **One icon for both:** at home it uses your network, also without Tailscale, and away it uses Tailscale. Tap the computer's name on the phone to see which one. This needs the [certificate](#phone-access). If you have a second icon from before, you can delete it.
- **It's off until you turn it on,** also when this computer is connected to Tailscale. If its Tailscale IP address changes, like with another account, you turn it on again.
- **Who can connect:** everybody in your tailnet can ask, and only phones you allow get in. Nothing is opened to the rest of the internet.
- **Several computers:** the main one needs this, and those on another network. Turn it on on the others too, if you want to reach them away from home while the main one is off.
- **What Tailscale sees:** it connects the two devices, and passes the data on if they can't reach each other directly. It can't read it.
- **It stopped working?** Look whether Tailscale is connected on both. It asks you to log in again from time to time, after 180 days unless you change that. The computer has to be awake.

The phone's pages in `app/web` are a copy from the `quotaboo-web` repository, which can also run without the app. Change them there, then run `npm run app` in it.

## Desktop app

The dashboard in a window of its own, for when VS Code isn't open or installed. It shares its data and settings with the extension, so you can use both.

There are no ready-made downloads. Build it on the system you want to use it on, with Node.js 22.12 or later:

```bash
cd app
npm ci
npm run dist
```

| System | What you get in `app/dist` | Size |
|---|---|---|
| Linux | `.deb` (`sudo apt install ./app/dist/QuotaBoo-*.deb`) and `.AppImage` | 100 to 130 MB |
| Windows | An installer | About the same |
| macOS | A `.dmg` for each kind of Mac | About the same |

`npm start` runs it without building anything.

- **Tray icon:** click it for a small popup with a bar for each limit, what's left and when it resets. Hover over it for a quick look, or right-click for the menu. On macOS a click opens the menu, and **Show limits** there opens the popup. Closing the window leaves QuotaBoo running in the tray, so alerts and backups go on.
- **Small monitor:** the same bars in a small window, from the tray menu. It stays on top of other windows, except on some Wayland desktops.
- **Phone:** use QuotaBoo on your iPhone or Android phone, see [Phone access](#phone-access).
- **Chats** open in your system's terminal, and projects in VS Code if you have it, otherwise in the file manager.
- **Focus** shows the project you used last.
- **Add-ons** still need Node.js.
- **Other programs in it:** mkcert, and psmux on Windows. `app/get-tools.js` fetches them when the installers are made and only takes the exact files that were checked. Their licenses are in `app/LICENSES.txt`.

The packages aren't signed by a known developer. Windows warns you the first time: choose **More info > Run anyway**. macOS blocks a downloaded app until you allow it under **System Settings > Privacy & Security > Open Anyway**. It also asks once whether QuotaBoo may open Terminal. On Ubuntu 24.04 and later, use the `.deb`: the system can stop the AppImage from starting.

## Desktop monitor

A small window with what's left in each AI. Open it with the command **QuotaBoo: Open Desktop Monitor**, or under **Settings > General**. It stays on top of other windows; you can turn that off.

It shows only AI names and what's left in percent (the status bar shows what's used), so it can stay open in Privacy mode. There is one at a time, and it closes with the VS Code window that opened it.

| System | Where it is | What it needs |
|---|---|---|
| Linux | A window. On a Wayland-only desktop it can't stay on top | Python 3 with GTK 3: `sudo apt install python3-gi gir1.2-gtk-3.0` on Ubuntu and Mint |
| Windows | A window and a tray icon | Nothing extra |
| macOS | A window and a menu bar item | Nothing extra |

On Windows and macOS, closing the window only hides it. Use the tray icon or menu bar item to bring it back or quit.

## Add-ons

Add these from the setup page. A backup of each changed file is saved first.

| | Claude Code | Codex | Grok | Antigravity |
|---|---|---|---|---|
| Alerts | Reply finished, needs input | Reply finished, needs approval | Reply finished, needs input | Reply finished (needs input works without it) |
| Status line | Limits, daily budget and chat size | Codex limits and chat size | Limits, daily budget and chat size | Limits, daily budget and chat size, in the command line only |
| Continue a chat | `/continue-in` | `continue-in` | `continue-in` | `continue-in` |
| Folder limits and reserves that block prompts | Yes | Yes | Yes | Yes |

Files changed:

- **Claude Code:** `~/.claude/settings.json`, `~/.claude/commands/continue-in.md`
- **Codex:** `~/.codex/hooks.json`, `~/.codex/config.toml`
- **Grok:** `~/.grok/hooks/quotaboo.json`, `~/.grok/config.toml`
- **Antigravity:** `~/.gemini/config/hooks.json`, `~/.gemini/antigravity-cli/settings.json`

They work in chats started afterwards. Codex asks you to approve its hooks first. A status line you already have is kept.

Add-ons update together with the VS Code extension or the desktop app, whichever is newer. The Cinnamon widget and panel icon only update when you run `./install.sh` again.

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
| Grok 1 | `~/.grok/sessions` | Grok's log, as of its last check |
| Grok 2 | `~/.grok/agent-host/sessions` | `grok usage` |
| Antigravity | `~/.gemini/antigravity*/brain` | `agy usage` |

- Checking limits uses no tokens.
- Other [accounts](#several-accounts) have the same files in their own folders.
- Grok 2 support follows other projects' descriptions of its files, and hasn't been tried with a real Grok 2 yet. It doesn't say which chats are open, so those used in the last half hour are shown. Its chats are exported as notes.
- Names, folders and full exports of Antigravity chats need a VS Code version that includes Node.js 22.13 or later.
- Tokens count this computer only. Limits cover your whole account.
- Cached tokens are left out unless you turn on **Include cached tokens**.
- Hours of work left, usage by chat, usage breakdown and savings are estimates, because the formula behind the limits isn't published.

**What is saved**

Everything is in `~/.local/share/quotaboo`:

| Saved | Contents |
|---|---|
| Usage | Token counts, limits, dates, and model, folder, chat and branch names |
| `config.json` | Your settings, and the names and folders of your accounts |
| `handoffs/` | Notes from **Continue in…**. Those over a week old are deleted the next time you continue a chat |
| `timeline/` | Which chat was continued where. Up to 200, for 90 days |
| `salt.json` | A random number that makes the mark below |
| `backups.json` | When and where backups were made, never the password |
| `open-chats/` | Chat IDs, names, folders and shared pane IDs for each VS Code window. For 7 days, no messages |
| `programs/` | Which program each Codex, Antigravity or Grok 2 chat runs in, from the add-on. Ids, program numbers and times, removed after the program has ended |
| `checkpoints/` | Recent messages of your chats, for recovery. Up to 50 chats, for 7 days. Off by default |
| `notifications/` | Your last 100 alerts, for 30 days |
| `shown/` | Which notifications are on your desktop now, to take old ones away. Linux and Windows |
| `kept/` | Notes from Claude chats about to expire. Off by default |
| `imported/` | Notes from imported chats |

To notice when you sign in to another account, QuotaBoo keeps a scrambled mark of the account with its limits. Your email address isn't saved.

For chat efficiency and edit conflicts, QuotaBoo keeps counts and the names of files edited lately. Commands and their output are never saved.

**What leaves your computer**

- When you turn on phone access and allow a phone, what you chose to share goes to that phone, over your own network or your own tailnet with Tailscale. See [Phone access](#phone-access).

- Limits are checked through Claude Code, Codex and Antigravity, with your existing sign-in.
- Service status comes from the public status pages of Claude, OpenAI, xAI and Google Cloud. Nothing about you is sent. Google has no page for Antigravity itself, so its status is a hint.
- Chat notes go to another AI only when you choose to continue there.
- If you set up [several computers](#several-computers), token totals and limits go to the folder you chose.

Notes remove passwords and keys they recognize, but can miss some.

### Privacy mode

Turn it on before you share your screen: with the shield in the dashboard, or the command. It hides the names of chats, folders, files, branches, skills, connectors and accounts in the dashboard, status bar, new alerts, widget and panel icon. Limits and token counts stay visible.

Continuing chats, jumping to them, search, clean-up lists and project notes are off while it's on, because they show names.

It works in all windows at once. It doesn't change your chats, notes or earlier alerts, and doesn't cover the AIs themselves. Alerts that arrive while it's on stay without names in the list.

## Development

Plain JavaScript, with no build step for the extension.

```bash
npm test
cd app && npm ci && npm test   # the desktop app, in a real window
```

| File | What it does |
|---|---|
| `collector.js` | Reads logs and limits, sends alerts, prints the data as JSON (`--csv` for CSV) |
| `insights.js` | Estimates, tips and forecasts |
| `activity.js` | Counts repeat reads, long results and failures in each chat |
| `notifications.js` | Alert history, snooze and quiet hours |
| `journal.js` | Handoff timeline and recovery |
| `reopen.js` | Which chats were open when a window closed |
| `close-chats.js` | Closes the old chats that you chose, with their terminals |
| `settings.js` | Settings and their defaults |
| `compact.js` | Auto-compact |
| `handoff.js` | Notes and continuing chats |
| `search.js` | Chat search |
| `storage.js`, `cleanup.js` | Disk space and clean-up |
| `platform.js` | Differences between Linux, Windows and macOS |
| `extension.js`, `media/` | VS Code extension and dashboard |
| `transfer.js`, `lock.js` | Export and import, and their encryption |
| `backup.js` | Scheduled backups |
| `sync.js` | Usage from several computers |
| `display.js` | What one window shows: Privacy mode and the open project |
| `preview.js`, `project.js` | Notes preview and project notes |
| `desktop.js`, `desktop/` | Desktop monitor |
| `desklet/`, `applet/` | Cinnamon widget and panel icon |
| `antigravity.js`, `grok.js` | Where Antigravity and Grok keep their chats and limits |
| `app/` | Desktop app. `app/vscode.js` stands in for VS Code, so `extension.js` runs there unchanged |
| `claude-code/` | Add-ons for all four tools |
| `logo-options/` | Logo artwork |

Every push runs the tests on Linux, Windows and macOS.

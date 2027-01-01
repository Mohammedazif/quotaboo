# QuotaBoo multi-account plan

Claude, Codex and Grok can each have multiple accounts. Antigravity keeps one account per computer. Keep each account's limits, budget, alerts and chat history independent. Usage can be viewed per account or combined. Existing chats reopen with their original account.

## What each interface shows

| Interface | Account layout and controls |
| --- | --- |
| Desktop app | Group limit cards by provider. Show the account name, plan, limit windows and reset times. Put add, rename, sign in, start chat, visibility, pinning, default and ordering controls under Settings → Accounts. |
| iPhone | Keep the compact limits view for single accounts. Group multiple accounts into horizontally scrollable provider rows. Tap an account for details. Filter chats, terminals, usage and alerts. Choose an account and folder when starting an AI terminal. An AI handles its own sign-in in a shared terminal on the computer. Remove accounts in desktop settings, which handles their add-ons. |
| VS Code extension | Use the same grouped overview, settings and account order as the app. Keep the status bar compact with one account per provider and a count of the others. Show all visible accounts in the hover and use the shared order in account pickers. |
| Cinnamon widget | Group accounts by provider in the shared order. Show their own limits, reset times and budgets. Keep the widget's visibility settings available. |
| Cinnamon panel | Keep the panel label compact with one account per provider and a count of the others. Show individual accounts in the popup in the same order as the widget. Keep the panel's visibility settings available. |

## Ordering

- Provider order starts with Claude, Codex, Grok and Antigravity. Allow a saved custom order per computer.
- Within each provider, signed-in accounts come first. Within each group, pinned accounts come first, then the preferred account, then alphabetical order. Offer custom, alphabetical, most remaining, least remaining, resetting soon and recently used modes.
- For quota sorting, choose the shortest quota window with a current reading. Put accounts without a reading after accounts with data.
- Sort chats and terminals by needs input, working and then latest activity. Sort projects with active projects first and recent projects next. Show newest alerts first and rank usage by token count.
- Save account preferences with stable account IDs. Keep the same order across the app, phone, VS Code, widget and panel for the selected computer. Use accessible move controls for custom order.
- Remember each phone's selected account filter. The selected computer and account stay visible when a filter is active.

## Account actions

- Start chats with an explicitly selected account or the provider's saved default when offered in a picker.
- Use the existing sign-in flow. Keep sign-ins and their configuration folders on the computer.
- Keep duplicate subscription detection for quotas. Preserve per-account usage and chat ownership.
- Let each account use an automatic, manual or off daily budget.
- Keep account management within full access on the phone and follow the existing Privacy mode checks.

## Verification

Check one account and multiple accounts, shared order and old settings, small iPhone layouts, privacy and dashboard-only access, exact account selection in terminals and Cinnamon widget and panel output. Run source tests before any separate packaging step.

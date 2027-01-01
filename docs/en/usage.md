# SolveSync · User guide

[Home](../../README.md) · [简体中文](../zh-CN/usage.md)

## Language and appearance

Use the language icon to the left of the theme button. Browser default tries your preferred languages in order and falls back to English. The manager and board share the same browser preference. You can select Simplified or Traditional Chinese, English, Japanese, Korean, Russian, French, German or Spanish. Names and custom footer content stay as entered. The theme button cycles through system, light and dark.

## Contest manager

Open /manage/ locally before allowing public access. Initial setup requires a direct connection with both the host and client on loopback IP addresses. Set a root password and serve production traffic over HTTPS. Account names accept 1–48 ASCII letters, digits, underscores, periods or hyphens. Passwords require at least eight characters and at most 256 bytes.

Root manages all accounts and contests. Organizers manage their own contests. Sessions last eight hours. Disabling an account or resetting its password revokes its sessions. Root can generate a 24-character password when adding an account. Use the eye button to reveal the password. The account menu allows password changes and renaming with the current password. Root has a fixed name. Renaming preserves ownership. Changing the password signs you out.

Create a contest with local start and end times, a team and a captain. Add members now or later. Distribute each token privately from contest details. Members use the same site address. Participants can sign in and view the board at any time. Only live contests accept changes to challenges and progress through the board, imports and MCP.

The row menu offers editing, export and deletion. Owners can edit both times and the roster at any stage. Root can manage all contests. Changing the schedule can reopen a contest without clearing progress. Keep the former captain on the roster to retain their access. Removing a member revokes access and claims but keeps solves. Rejoining generates a new token.

Export retrieves the original creation JSON even if details cannot be parsed. Newly issued tokens are excluded. Deletion requires the exact contest name. It removes the catalog entry and snapshot and closes the board, retaining its database on disk.

## Sign-in tokens and footer

Reset a token to revoke it and its active sessions. Authentication uses digests. Recoverable tokens are encrypted with AES-GCM. Protect links.key with your backups. Older digest-only tokens require a reset before display. Root can preview and save filtered HTML under Site settings. Both pages display the [repository](https://github.com/y1chu666/solvesync) above the optional footer.

Use the question mark beside Footer HTML for the tag list and a copyable example. The site operator supplies the logo via an absolute HTTPS URL. Links accept HTTP and HTTPS. Check the preview for filtered markup. Scripts, styles and event handlers are removed.

Click outside a dialog or press Esc to close the top layer. Unsaved form changes require confirmation.

## Board

Open `/` and enter your token. The eye button reveals it until the input loses focus or you submit the form. Each row holds one category, up to seven per page. New unsolved challenges appear first, followed by recent solves. Arrows indicate horizontal scrolling.

- Claim, release, solve or reopen your own solves. Multiple members can work on a challenge.
- Captains can add challenges, assign or correct solvers and reopen solves in Settings. Edit or delete unsolved manual challenges, including API imports. File imports follow the source file.
- The sidebar shows activity and your results. Sort locally by time or category. Each section scrolls separately.
- Solves flash green and reopens orange for five seconds. Background tabs retain the latest pending highlight for up to 100 challenges until visible again.
- Allow notifications in browser site settings. Captains see presence and notification warnings separately.

## Member sessions

The browser shares one board identity across tabs. Refreshing the page keeps the session. Signing out, removing a member or rotating the token revokes access. The token remains valid after the contest. Old links no longer sign members in. Rotate any token previously exposed in a recording.

Sessions started before or during a contest expire two hours after its scheduled end. Schedule changes adjust active contest sessions. Expired sessions stay expired. After the contest or without a schedule, a browser session cookie lasts at most two hours from sign-in. Reopening a contest leaves these review sessions unchanged.

# Launchd Jobs

A local macOS launchd manager for Orca Desktop. The plugin key is `avonar.launchd-jobs`. The English right-sidebar panel uses Orca's native TSX components and follows its theme. The trusted worker uses macOS tools directly. It does not contact external services, start agents, register a scheduler of its own or spend tokens. Your commands run with their own permissions and can have their own side effects.

## Local installation

Use macOS with Orca Desktop 1.4.306 or later and an active local workspace. A fresh checkout includes the bundled worker. Install from the repository root or use `dist` after a local build. If using the ZIP, extract it first. Select the folder containing `orca-plugin.json` in Settings → Plugins → Add plugin → From a folder. Review and approve the trusted worker. It has your macOS account's access. Enable the plugin if necessary.

Alternatively run the following from the repository root with the Orca CLI on PATH.

```sh
orca plugin install "$PWD"
```

If Orca requests approval, review its summary and run the exact command it prints with the matching fingerprint. No npm installation is required to use the bundle. Open the calendar icon in the right sidebar or use `orca plugin open avonar.launchd-jobs`. The manifest uses separate publisher and id fields for the local key.

For development use `orca plugin dev load ./dist` instead of installing. Remove that registration with `orca plugin dev unload ./dist` before a normal installation. A development folder can override an installed plugin and reload changed code automatically.

## Using the panel

Search by name, label, command preview or file path. Filters includes status, sorting, favorites, system visibility and refresh settings. Frequency sorts manual jobs first, then scheduled jobs from least to most frequent, then login and event triggers, then unreadable files. Jobs with both timed and login triggers use the timed frequency. Stars break ties. Other sorts group jobs by source. Preferences live in Orca's plugin-local storage. The list refreshes every 15 seconds while visible, every 4 seconds in Logs, and pauses for editing and confirmation. Choose a job name for Overview, Configuration, Logs and Raw plist. Use the ellipsis for actions. The play icon asks before running a loaded job.

The Command Palette offers **Launchd Jobs: Open**, **Create Job**, **Refresh**, **Run Job** and **Search Jobs**, all under the same prefix. Run Job filters to available services and still requires selection and confirmation. The worker uses the public CLI in /Applications/Orca.app to reveal the panel. With a relocated app or no workspace, open it manually. The components SDK provides a sidebar and file-bound editors. There is no independent full-page Automations contribution, programmatic focus of the search input or native row context menu.

### Create a job

1. Choose **New job**, give it a name and a unique label such as `local.example.report`. Name is the optional plist Comment. An existing Label is fixed. Use Duplicate for another identity.
2. Enter an executable such as `/usr/bin/python3` and an argument array such as `["/Users/me/report.py", "--quiet"]`. The form supplies argv[0]. For Bash or Zsh select Shell command, choose the shell path and enter the script. It receives a single `-c` argument followed by your command. Use absolute paths and set PATH explicitly when necessary. Interactive shell profiles are not guaranteed.
3. Click the schedule next to an edit icon. Choose **Interval** and set Every and Unit, or select Hourly, Daily, Weekly or Monthly and choose the day and time. **Add time** creates another entry. Choose **Custom calendar** for month, day, weekday, hour and minute selectors. Any matches every value. Day and weekday match if either matches. Check the preview and choose **Review → Confirm**. Saving a loaded job reloads it and can start it immediately.
4. **At login** uses RunAtLoad, which also fires at manual bootstrap. **Also run at load** combines it with a timed schedule. Manual only clears time triggers and RunAtLoad. KeepAlive and other existing events can still run the service. Calendar estimates use the Mac's local clock. For mixed schedules, Next describes the calendar match.
5. Under Environment and logs enter a JSON object of string values and absolute log paths with existing parent directories. Review and confirm. Loading may execute the job immediately. Clear Load after saving to create only the file. Changing a registered job reloads it. An unloaded job remains unloaded on edit.

## Scope and behavior

| Source | Domain | Access |
| --- | --- | --- |
| ~/Library/LaunchAgents | gui/current uid | Owned regular user files |
| /Library/LaunchAgents | gui/current uid | Read only |
| /Library/LaunchDaemons | system | Read only |

LaunchAgents run in the user's login session even when Orca is closed. They do not gain pre-login execution. The scan covers direct .plist children, including binary plists. It excludes Apple system trees and services registered without a file there. Invalid files appear with diagnostics. Symbolic links are refused, multiple links and mismatched registered paths lock controls. The worker never requests sudo.

- Run now uses kickstart. Restart uses kickstart -k. Stop sends SIGTERM and KeepAlive may relaunch the process.
- Disable and Enable set the persistent launchd override. Disable alone can leave a service active. Use Unload to remove it from this session. Enable does not bootstrap a service.
- Load uses bootstrap. Unload uses bootout. Delete backs up and removes the plist and unloads it if registered. Scripts, log files and persistent launchd overrides remain.
- Status comes from print and print-disabled. A running PID takes precedence over a disabled override. Exit information and run count are only shown when launchd supplies them. A nonzero last exit or termination signal can also reflect an intentional stop. macOS does not reliably expose the last start time. No timestamp is inferred from log modification dates or plugin activity.
- Logs reads the last 16 KiB per configured regular file. It cannot recover output that was never redirected. Open log and Open plist use TextEdit. The plugin masks existing environment values in details, the form and XML. Leave the mask unchanged to retain a value. Replacement values are visible while typing. The original file, backups, command arguments, logs and external editor can contain plaintext secrets. Duplicate retains environment values and unknown keys. Check paths, triggers and credentials before saving.

## Results and output

The list shows the latest exit code or termination signal reported by launchctl. **Overview → Load history** queries the local macOS journal for up to 50 service activity changes in the last two hours. An inactive event records a transition. Only launchctl supplies the latest result. Journal coverage varies by system and permissions.

**Logs → Save output to files** captures streams that have no path or use /dev/null. Confirm to save and reload a registered user job. Existing custom destinations stay in place. Disabling restores the previous destinations for the captured streams. Private files under ~/Library/Application Support/avonar.launchd-jobs/Logs accumulate until manually cleared. A silent command can succeed with empty logs.

**File tail** shows the newest 16 KiB. **Last run** is available for dedicated plugin files when two idle observations in the same worker session bracket exactly one run. It reads only the new bytes, capped at 16 KiB. Keep the panel visible with refresh on for this view. A gap, rotation, worker restart or missed observation can make the latest boundary unavailable. Capture continues while Orca is closed.

## Recovery and limits

Changes are serialized. The worker checks file revisions, validates through plutil, saves the old bytes before replacing or deleting, and uses a same-directory atomic rename or exclusive link. It attempts to restore the previous file and registration if bootstrap fails. External modifications, launchd failures or a crash can still require manual recovery. A restart cannot undo effects of commands already run. Converted XML normalizes formatting, key order and comments. The form patches only managed keys and preserves other plist values and the original XML or binary format.

Private backups are under `~/Library/Application Support/avonar.launchd-jobs/Backups`. Look for the original Label inside the timestamped plist. Keep these files private and prune them manually. The adjacent history.json stores the last 500 successful management actions, with up to 30 shown per path. This is not a run history. The scanner accepts files up to 4 MiB. Orca limits editable XML to 16,384 characters, code previews to 60,000 characters here, and message sizes can further limit very large configurations. Use an external editor for such files. The panel paginates at 15 jobs. Removing the plugin does not remove launchd jobs or backups.

## Build and verification

Use Node.js 22 or newer and the Orca CLI. Run from the repository root.

```sh
orca plugin types .
npm ci
npm run check
npm run integration
```

The check runs TypeScript, bundles the worker and XML library, runs Node tests and Orca panel tests separately and checks the install folder. Integration temporarily registers a random label in the current GUI domain with /bin/echo, checks its output and cleans up in a finally block. It requires a logged-in macOS desktop. Unit tests simulate failed bootstrap and use isolated folders. Never point integration tests at production labels.

The source is split between panel and form, model and calendar calculations, launchctl, plist conversion, file transactions in service and the worker bridge. The build uses the public [Orca SDK](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md). References include the [official catalog](https://github.com/stablyai/orca-plugins), [community catalog](https://github.com/stablyai/orca-community-plugins), [Scheduled Scripts](https://github.com/Prakashmaheshwaran/scheduled-scripts), and the local launchctl(1) and launchd.plist(5) manuals.

MIT. The bundle includes the separate @xmldom/xmldom license.

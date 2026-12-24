# Google Cloud Logging

[Usage guide](../usage.md) · [Log panes](log-panes.md) · [Structured logs](structured-logs.md)

## Open a Google Cloud Logging project

1. [Install the Google Cloud CLI](https://docs.cloud.google.com/sdk/docs/install-sdk) on your Mac. In Terminal, run `gcloud auth login` to sign in, then `gcloud auth list` to see the available accounts.
2. Click **Add Cloud project…**. If the sidebar is already open, choose **Google Cloud Logging** from the arrow menu first.
3. Enter the **Project ID**. In **Google Cloud CLI account**, enter an account name from the list or leave the field blank to use the active CLI account.
4. Choose **Connect**. Barktail checks whether the account can list logs. It saves the project even if there are no recent entries.

Select the project to open up to 50 recent entries and follow new ones. The newest entries appear at the bottom. Click an entry to [inspect its JSON](structured-logs.md).

## Use different accounts side by side

Suppose you use `dev@example.com` for one project and `ops@example.com` for another. If you’re already signed in to the first, [sign in to the second without changing the default](https://docs.cloud.google.com/sdk/gcloud/reference/auth/login).

```sh
gcloud auth login ops@example.com --no-activate
gcloud auth list
```

1. Add each project with its own account. For an existing project, open **… → Edit Cloud account…**, enter the account, and choose **Save account**.
2. Select the first project. Open the second project’s **…** menu and choose **Add right** or **Add below**.
3. Hover over each cloud icon to check the configured account. Saved views use their parent project’s account.

Barktail checks access before applying a change. If the new account can’t read the project, the previous account and panes stay in place. A successful switch reloads only that project’s panes. Clear the field and save to return to the active CLI account.

An explicit account applies to access checks, log history, live tail, polling, and timeline counts. Barktail ignores [CLI token, credential file, and impersonation overrides](https://docs.cloud.google.com/sdk/docs/authenticate#credentials-priority) for those calls. Leave the field blank if you rely on those overrides. Barktail saves the account name locally and leaves credentials with `gcloud`.

## Save a log view

Open the project’s **… → Add log view…**, enter a name such as **Errors**, and paste a [Cloud Logging query](https://docs.cloud.google.com/logging/docs/view/logging-query-language). For example, to see errors and higher severity entries from Cloud Run services, use this filter.

```text
resource.type = "cloud_run_revision"
severity >= ERROR
```

Choose **Save view**. Views appear alphabetically under the project. Select a view to apply its filter within the chosen time range, or select the project for unfiltered logs. Any timestamp conditions in your query further narrow the range. Use **… → Edit view…** or **Remove view** on the view itself.

Each view and the unfiltered project remember their own time range, display controls, and [summary fields](structured-logs.md#add-fields-to-the-summary). In a saved view, turn on **Group by trace** in the toolbar to [read related events together](structured-logs.md#group-events-by-trace).

## Browse the timeline

Use the time range to the left of the log controls to choose **Last 24 hours**, **Last 7 days**, **Last 14 days**, or **Last 30 days**.

- Turn on **Timeline** to count matching entries across the range. The highlight follows the logs in view as you scroll. Choose **Refresh Cloud timeline** for updated counts.
- Select a bar to load its interval. If the entries leave space, Barktail fills it with earlier matches. The selected bar stays highlighted while you browse.
- Hide the timeline to resume live logs after selecting a bar.

**Estimated** means Barktail sampled a busy range. If your query already samples by `insertId` and counting reaches its limit, try a shorter range or a narrower filter.

### Load older or newer entries

Scroll to the top for **Load older logs**. After selecting a bar, scroll to the bottom for **Load newer logs** while later pages remain. Both actions stay within the time range. Click the action or keep scrolling in that direction. If all rows fit on screen, use **Home** or **End** to reveal the action.

At the newest page, **Refresh logs** merges fresh entries into the retained history. The refresh row disappears when the request finishes. In live mode, **Follow latest** takes you back to the newest entries.

## Troubleshoot Cloud Logging

Barktail checks saved projects at launch and when you switch back to the app. A green cloud means the check succeeded. Hover over a red cloud for details.

| Symptom | What to try |
| --- | --- |
| Sign-in expired | Sign in again to the project’s account. For a named account, use `gcloud auth login EMAIL --no-activate`. Choose **Retry Cloud logs** in live mode, even if the timeline is open. |
| Access denied | Check the project ID and account. The account needs `logging.logEntries.list`, included in the [Logs Viewer role](https://docs.cloud.google.com/logging/docs/access-control) (`roles/logging.viewer`). |
| Barktail can’t find `gcloud` | Run `gcloud version` in Terminal. Barktail checks PATH, common Homebrew and SDK locations, and your interactive login shell’s PATH. To use the current Terminal’s PATH, launch `/Applications/Barktail.app/Contents/MacOS/barktail` from there. |
| Polling instead of live tail | Barktail checks for new entries every five seconds with `gcloud logging read` when live tail is unavailable. Check that [`gcloud beta logging tail`](https://docs.cloud.google.com/sdk/gcloud/reference/beta/logging/tail) and [Python’s gRPC package](https://docs.cloud.google.com/logging/docs/view/streaming-live-tailing) are available. Hide the timeline and choose **Refresh Cloud logs** to retry. |

### Browse cached logs offline

When access expires or the network drops, select the project or a saved view and choose **Load older logs** at the top. You can also select a cached timeline bar and browse nearby entries in either direction.

Barktail keeps a separate cache for each explicit account. Leaving the account blank uses the original default cache, even if you change the active account in Terminal. See [local data and removal](settings.md#local-settings) for cache limits and what happens when you remove a project.

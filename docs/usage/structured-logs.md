# Structured logs

[Usage guide](../usage.md) · [Log panes](log-panes.md) · [Google Cloud Logging](google-cloud.md)

Barktail recognizes [structured Google Cloud log entries](https://docs.cloud.google.com/logging/docs/structured-logging) in worktree files and Cloud streams. You can try the steps below with the **Payment retry** entry in the [sample logs](../../DEVELOPMENT.md#try-sample-logs).

## Inspect and copy JSON

Click a structured row to open its JSON tree. You can keep several entries open. The summary and JSON controls stay visible as you scroll through long values such as stack traces. Barktail preserves their line breaks and indentation.

- Click a branch’s chevron to toggle it. Use the controls at the top right to expand or collapse all nested fields.
- Click a value and choose **Copy value** to copy just that value. The row’s clipboard button and the JSON viewer’s copy button both copy the full original JSON.
- Hover over a local timestamp to see the original timestamp. Barktail displays milliseconds when a timestamp is available.

**Follow latest** keeps showing new lines while entries are open. Scroll up or turn it off to hold your place. An expanded row stays open if you hide its file and show it again while the entry is still in memory. Clearing the pane or letting the entry leave its history removes the expansion.

## Add fields to the summary

Click a JSON value, such as `attempt` in the sample entry, and choose **Add field to summary line**. A badge after the log level shows the value on each row that contains the field.

Hover over a badge to see the field path. Click or right-click it for **Copy value** or **Remove field from summary line**. Copying gives you the full value even if the badge is shortened.

Worktree panes remember fields individually. Each saved Cloud view and the project’s unfiltered log have their own fields, shared by panes showing that source.

## Filter by a value

Click or right-click a JSON value or summary badge and choose **Show matching entries** or **Hide matching entries**. For example, choosing **Show matching entries** on `attempt` with the number `2` keeps rows with that exact value at that path.

The filter applies to the current pane, including incoming entries and pages loaded in either direction. It stays active when you select a Cloud timeline bar or return to live logs. Choose **Clear value filter** above the output to show all loaded entries again.

## Read HTTP requests

An HTTP summary shows the timestamp, level, summary badges, trace badge when present, colored method, status code, user agent, optional payload message, and URL. The URL appears in muted text when the row includes a payload message.

Recognized browsers show their name and reported version, such as **Safari 26.1**. Other user agents show up to 39 characters. Hover over a browser label or shortened value for the full string. Expand the row for the original [LogEntry fields](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry).

## Group events by trace

Open a [saved Cloud log view](google-cloud.md#save-a-log-view) and turn on **Group by trace** in its toolbar. Barktail remembers the choice for that view. Consecutive entries with the same trace collapse into one row.

The group shows the first timestamp, event count, and full request URL when available. It shows the last timestamp if it falls in a different second. Expand the group to see each event’s date and time and open or copy its JSON.

- Hover over the blue trace icon for the full trace ID.
- Each summary badge takes its value from the newest event containing that field. Hover for the path and that event’s timestamp.
- With **Log filenames** set to **Text**, the column lists distinct sources. In **Icon** mode, hover over the file or stacked files icon for the names.

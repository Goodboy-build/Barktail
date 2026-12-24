# Log panes and controls

[Usage guide](../usage.md) · [Structured logs](structured-logs.md) · [Settings](settings.md)

## Split the log view

1. Click inside a pane or on its title. A blue outline marks the active pane. The other panes dim.
2. In the sidebar, hover over a worktree, Cloud project, or saved view, or use **Tab** to reach its **…** menu.
3. Choose **Add right** or **Add below**. The selected source opens beside the active pane, and the original stream keeps running.

Selecting a source directly in the sidebar replaces the active pane’s source. In a dimmed pane, click a structured message once to activate the pane and again to expand or collapse it. The chevron, copy button, and links work on the first click.

| To do this | Action |
| --- | --- |
| Resize a split | Drag its divider, or focus the divider and use the arrow keys. |
| Reset a split to 50/50 | Double-click the divider. |
| Move a pane | Drag its title or grip onto the top, bottom, left, or right edge of another pane. |
| Swap two panes | Drop one pane in the center of the other. |
| Close a pane | Click its close button. The adjacent panes take the space. |

Barktail restores your layout, divider positions, sources, and viewer settings when you reopen the app. In a short pane, scroll over the controls to reach the output, then scroll inside the output to browse entries.

## Follow the live stream

Scroll up to pause **Follow latest**. New entries keep arriving in the background. Scroll to the bottom to resume following, or click **Follow latest** to jump back. If you turned following off manually, click it again to resume. With macOS **Reduce Motion** enabled, the jump is immediate.

For older history, [read earlier lines from worktree files](worktrees.md#read-older-lines) or [page through Cloud entries](google-cloud.md#load-older-or-newer-entries).

### Change how rows look

- **Wrap lines** switches between wrapping and horizontal scrolling.
- **Log filenames** shows each source as **Text** by default. Choose **Icon** to see names on hover or focus, or **Hidden** to remove the column. In narrow panes with wrapping enabled, filenames appear above messages.
- Hover over a row and click its clipboard icon to copy the line. For a structured entry, this copies the original JSON. Click an HTTP or HTTPS link to open it in your default browser.

See [terminal defaults](settings.md#set-terminal-defaults) for which choices carry over to another pane.

## Find text in logs

Press **⌘F** in the active pane. Barktail highlights case-insensitive matches in loaded rows, including messages, displayed summary fields, and trace IDs.

- **Enter** moves to the next matching row. **Shift+Enter** moves to the previous one.
- Moving to a match pauses following and opens its trace group if needed.
- **Esc** closes Find and removes the highlights. Clearing the search closes groups that Find opened and keeps groups you opened yourself.

To limit which entries appear, use a [file filter](worktrees.md#choose-files), [JSON value filter](structured-logs.md#filter-by-a-value), or [saved Cloud query](google-cloud.md#save-a-log-view).

## Use the timeline

Turn on **Timeline** above the log output. Hover over a bar for its time and count. Use the magnifying glasses to zoom and the arrows to move through a zoomed range.

- **Worktrees** plot loaded entries. Click a bar to jump to the first entry in that interval. Live lines without timestamps use their arrival time. Older untimed lines remain available in the output.
- **Cloud projects and views** count entries across the selected range. [Select a bar](google-cloud.md#browse-the-timeline) to load that interval and browse earlier or later pages.

## Clear a pane

Click **Clear logs** in the pane or press **⌘K** to clear only the active pane’s in-memory history. Other panes keep their rows, even if they show the same source. Live streams keep running. Files and offline Cloud caches stay intact, so you can load earlier entries again.

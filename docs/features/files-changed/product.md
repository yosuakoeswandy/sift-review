# Files changed

The **Files changed** tab shows the diff. It has two views, switched at the top: **Files**, the diff file by file in path order, and **Walkthrough**, the same changes regrouped in reading order ([walkthrough](../walkthrough/product.md)). This page is about Files.

## Finding your way

- **File tree** on the left, folders first, with each file's change (added, modified, deleted, renamed) and its Viewed state. Filter it by name.
- **Attention bar**: how many files are Must read, Worth a look and Skim/skip. Click a level to hide its files from the list and the tree, and again to show them. Going to a place in a hidden file, such as a decision's lines, shows its level again.
- **Attention highlight** on each file name, so the important ones stand out while you scroll. Hover a file's path in its header, or move the keyboard's focus to it, to see the agent's reason: what to look for, or why it is fine to skim. Hover a file in the tree to see it there too.
- **Collapse skim/skip** closes every Skim/skip file at once, leaving its header in the list.
- **Unified** or **Split** layout.
- **A file's header stays at the top of the window** while you scroll through its lines, so its path, Viewed and the comment button are always at hand. Closing a file from there, or ticking Viewed, keeps its header where it was instead of leaving you further down the page.

Files start open, except deleted files, files with more than 400 changed lines, and files you marked as Viewed.

Code is shown in syntax colours, in the light or dark theme you use. The dark theme is nearly black, with few, clear colours: keywords, strings, values, functions, types and properties each have one, and everything else is plain text. The colours come from the lines in the diff only, not the whole file, so a line inside a long comment or string that opens above the hunk can be coloured as code. Files of a language Sift does not know, and very long lines, stay plain.

## Seeing more of a file

A diff shows only the lines around each change. The bar above a change names where it starts, such as `@@ -24,6 +25,8 @@`, and has arrows that show what lies beyond it:

- **Expand up** and **Expand down** show 20 more lines above the change below the bar, or below the change above it.
- **Expand all** replaces them when 20 lines or fewer are left between two changes, and shows those.
- **Expand all lines**, beside the file's path, shows the whole file around its changes. Once it does, or once the file could not be read, the same button is **Collapse expanded lines** and shows only the diff again.

The lines are read from GitHub the first time you ask for some of a file. They are numbered like the rest and coloured like it, but they are not part of the diff: no comment goes on them. A file that was added or deleted is whole in its diff, so it has nothing to expand.

Beside the path is also **Copy file path**.

## What the triage adds to the diff

- **Focus bands** beside the line numbers of the lines where your time is best spent, with a note on what they do.
- **Decision markers** beside the lines a decision is about. Open one to read the decision's card in place, answer it, and move to the **Previous** or **Next** decision.

See [risk and attention](../risk-and-attention/product.md) and [decisions](../decisions/product.md).

## Viewed

Tick **Viewed** on a file once you have read it. The file closes; untick it to open it again. The mark is GitHub's own: it shows on github.com too, and GitHub clears it when the file changes in a later push.

## Commenting

Hover a line and click the plus to comment on it; shift-click or drag to comment on a range of lines; or comment on a whole file from its header. While you drag, the lines the comment will be on are highlighted, and they stay highlighted while its form is open. Send the comment at once, or add it to your review to send later. See [comments and reviews](../comments-and-reviews/product.md).

Your pending comments sit on their lines with Edit and Delete. Review threads already on the pull request appear on their lines too.

## After a push

When the latest push is newer than the triage, Files changed shows the current diff without the triage, so you never see attention or decisions placed on the wrong lines. A notice offers **Show the diff at the triaged commit**: the triaged diff, with the triage on it, but without review threads and without commenting, since comments go on the current diff only. **Show the current diff** brings you back.

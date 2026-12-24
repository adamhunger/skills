# Verbs and views

Written out from the catalogue the tool itself uses (`mm verbs` prints the same). A verb is a JSON object: `{ "verb": "<name>", ... }`.
Ids may be shortened to the form the outline shows in brackets.

## Verbs for a tree

### add

Make a new node under a parent.

  - `parent`: id of the node it goes under
  - `title`: its text (optional)
  - `before`: id of a sibling to sit just above (optional)
  - `after`: id of a sibling to sit just below (optional)
  - `side`: "left" or "right", only under the centre of a tree (optional)
  - `id`: the id to give it (optional; one is chosen if absent)

Afterwards: The node exists as a child of the parent, which is unfolded. Nothing else moves.

### rename

Change a node's text.

  - `node`: id
  - `title`: the new text

Afterwards: Only that node’s text differs.

### remove

Delete nodes, each with everything under it.

  - `nodes`: list of ids

Afterwards: Those branches are gone, and so is any cross link that touched them. The centre of a tree cannot be removed.

### move

Put nodes, with everything under them, under a different parent.

  - `nodes`: list of ids
  - `parent`: id of the new parent
  - `side`: "left" or "right", only when the new parent is the centre of a tree (optional)

Afterwards: Each node is the last child of the new parent, its own branch unchanged. Moving the centre of a tree joins that whole tree to the parent. A node cannot go under itself.

### shift

Move nodes one step up or down among their siblings.

  - `nodes`: list of ids that share a parent
  - `by`: -1 (up) or 1 (down)

Afterwards: Only the order under that one parent differs.

### wrap

Put a new node between a node and its parent.

  - `node`: id
  - `title`: text of the new node (optional)
  - `id`: the id to give it (optional)

Afterwards: The new node stands where the node stood, and the node is its only child.

### detach

Cut a node from its parent: it becomes the centre of a tree of its own.

  - `node`: id
  - `side`: "left" or "right": the side its branches grow towards (optional)
  - `at`: [x, y] where the new tree sits, as an offset from its automatic place (optional)
  - `position`: MindMup’s own position value for the new tree (optional)

Afterwards: The node and everything under it are a separate tree in the same map. The opposite of move.

### paste

Add copies of whole branches under a parent.

  - `parent`: id
  - `branches`: list of branches in file form: { title, attr, ideas }
  - `ids`: ids for the new nodes, in reading order (optional)

Afterwards: The copies are the last children of the parent, with ids of their own.

## Verbs for a node

### note

Set or clear a node's note.

  - `node`: id
  - `text`: the note as plain text; empty clears it
  - `html`: the same note with formatting (optional)

Afterwards: Only that node’s note differs.

### picture

Set, replace or remove a node's picture.

  - `node`: id
  - `url`: the picture itself as a data: address (png, jpeg, gif or webp), kept inside the map; null removes it
  - `position`: "top" (default), "bottom", "left", "right" or "center" (behind the text) (optional)
  - `width`: drawn width in map units (optional; with height)
  - `height`: drawn height in map units (optional; with width)

Afterwards: Only that node’s picture differs.

### style

Set the look of nodes themselves.

  - `nodes`: list of ids
  - `set`: settings to change: background, color, fontSize, isBold, isItalic, isUnderline, isStrikethrough, textAlign; a value of null removes one
  - `clear`: true to remove all of the nodes’ own styling (instead of set)

Afterwards: Only those nodes’ own styling differs. Lines are untouched.

### fold

Fold nodes shut or open them.

  - `nodes`: list of ids
  - `folded`: true to fold, false to open

Afterwards: Only whether those nodes show their branches differs.

### place

Say where nodes sit on the canvas.

  - `places`: list of { node: id, at: [x, y] measured from the centre of its parent (for the centre of a tree: from its automatic place), or null for the automatic place; side: "left" or "right" (optional); position: MindMup’s own position value to keep in step (optional) }

Afterwards: Only where those nodes sit differs. Parents stay as they are, and so does order, except that a node given the other side of its centre joins the end of that side.

## Verbs for a line

### line

Set the look of one line: the line from a node to its parent, or a cross link.

  - `node`: id of the node whose line to its parent is meant, or
  - `link`: [from id, to id] of a cross link
  - `set`: settings to change: color, style, strokeWidth, arrowDirection, label; null removes one
  - `look`: a whole look to apply at once: { color, dashed, width, arrow } (instead of set)
  - `clear`: true to remove the line’s own styling (instead of set)

Afterwards: Only that line’s own styling differs.

### link

Draw a cross link between two nodes.

  - `from`: id
  - `to`: id

Afterwards: One more cross link exists. The tree is unchanged.

### unlink

Remove a cross link.

  - `from`: id
  - `to`: id

Afterwards: That cross link is gone. The tree is unchanged.

## Verbs for the whole map

### set

Change a setting of the whole map.

  - `setting`: "layout", "balance" or "lines"
  - `value`: for layout: "free" or "auto"; for balance: "compact" or "even" (every child of a parent gets the same room, so the middle one is level with it); for lines: { width, shape } with shape "curve", "fork" or "straight"

Afterwards: Only that setting differs.

### batch

Carry out several verbs as one change: all of them, or none.

  - `verbs`: list of verbs, carried out in order; a later one may name what an earlier one made (give "add" an id). Not undo, redo or another batch
  - `since`: the revision at which you read the map (optional): the batch is then refused if anyone else has since changed what it changes

Afterwards: Every verb in the list was carried out, as one step that one undo takes back; or none was, and the map is as it was.

### undo

Take back the last change, whoever made it.

Afterwards: The map is as it was before that change.

### redo

Make the last undone change again.

Afterwards: The map is as it was before the undo.

## Views

### maps

The list of maps.

### outline

A map as indented text, each node with its id.

  - `node`: id (optional): only this node and what is under it
  - `depth`: a number (optional): only so many levels below the start; a node cut short says how many are under it

### find

The nodes whose text or note contains some words.

  - `query`: the words

### node

One node in full: text, note, styling, parent and children.

  - `node`: id

### export

The whole map as a JSON file that names its schema in "$schema", to keep or pass on. It opens here like any map.

### log

Every verb carried out on a map: who, what, and at which revision.

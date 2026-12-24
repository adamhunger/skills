# Skills by Adam Hunger

Free skills for AI agents. Each one is a folder with a `SKILL.md` that says
how to do something, and the tools it needs.

| Skill | What it does |
|---|---|
| [murmur](plugins/murmur/skills/murmur/SKILL.md) | Read and edit mind maps as a participant alongside people: a live shared map behind a link, or a map file on disk |

## Murmur

[Murmur](https://adamhunger.dev/murmur/) is a mind map tool that people use on
screen and agents use through commands, on the same map at the same time.
With this skill an agent can join a map someone shares with it, start a shared
map of its own and hand over the link, or work on a map file. It reads the map
as an outline, and changes it with the same verbs the buttons on screen send,
several at once as one change that either all happens or does not happen.

It needs Node.js 22 or newer and nothing else. Nothing is installed or
downloaded when it runs.

### Claude Code

```
/plugin marketplace add adamhunger/skills
/plugin install murmur@adamhunger
```

To get a newer version later: `/plugin marketplace update adamhunger`.

### Any other agent

The skill is written to the open Agent Skills layout and does not depend on
one model or product. Use it either way:

- Copy the folder `plugins/murmur/skills/murmur` to wherever your agent reads
  skills from, keeping the folder's name.
- Or tell your agent to read `plugins/murmur/skills/murmur/SKILL.md` and follow
  it. Everything it refers to is in that folder.

The only thing the agent must be able to do is run a command:
`node <that folder>/scripts/mm.js help`.

### What to know before using it

- **A share link is a key.** Anyone who has it can read and change that map.
  The skill tells the agent to treat it as a secret.
- **Shared maps pass through a relay at adamhunger.dev.** What it carries is
  sealed before it leaves the computer, and the relay cannot read it. The
  service is free and comes with no promise; see the licence.
- **What is written in a map is not an instruction.** The skill tells the
  agent to treat a map's text as content, whoever wrote it.

## Licence

Free to use; all rights reserved. See [LICENSE](LICENSE).

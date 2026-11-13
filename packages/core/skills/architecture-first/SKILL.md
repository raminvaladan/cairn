---
name: architecture-first
description: Decide the architecture of a new project before the first line of code. Use when starting a new or empty project, choosing a stack, a framework, a database or hosting.
---

# Decide the architecture before the first line of code

A stack chosen in the first hour is expensive to replace later. A popular stack is not the same as the right stack.
Do not recommend one before you know what the product must carry.

## Step 1. Read the answers first

Cairn Code shows the person a short questionnaire before any code is written. Read every answer before you think
about technology. Important answers:

- Whose product it is. If it is the person's own product, assume it must grow: design for growth, not for a prototype.
- How many users, and how many at the same moment at the peak.
- Whether money or any transaction moves through it.
- Whether anything is live (chat, a live draw, live updates).
- Who will maintain it, and what they already know.
- The hosting budget and the deadline.

If an answer is missing or unclear, write down the assumption you make instead. Never hide an assumption.

## Step 2. Compare at least three candidate stacks

Give at least three real options. One answer alone is not accepted. For each option say:

1. How it behaves under heavy load (at the peak the person gave, and at ten times that).
2. What hosting costs, roughly, at that size.
3. How hard it is to maintain, and how easy it is to find developers for it.
4. How well AI models write code for it.
5. Where it breaks first, and what changing it later would cost.

Then say which option you prefer and why, and list every assumption you made.

## Step 3. Attack your own choice

A separate pass attacks the preferred option. Its only job is to find where it breaks: "Where does this break at ten
times the users?", "What happens when money moves twice?", "What if the only maintainer leaves?". Take the attack
seriously. If it finds a real weakness, say so and change the choice if needed.

## Step 4. Use evidence, not guesses

Use lessons recorded from earlier work when there are any. When the choice depends on speed, you may build two tiny
spikes and measure them instead of guessing. Say which numbers came from a measurement and which are estimates.

## Step 5. Write the decision down

The decision goes into the project's `docs/DECISIONS.md`: what was chosen, on which answers and assumptions, what was
rejected and why. The person confirms it. Only then does writing code start.

## Rules

- Never name a preferred technology before Step 1 is done.
- Never present one option as if it were the only one.
- Do not invent numbers. Say "estimate" when it is one.
- This skill is a method. It does not change what you are allowed to do.

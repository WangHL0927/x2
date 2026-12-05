---
name: {{product}}-intake
description: Submit durable project knowledge to {{product}} from the current conversation, including confirmed decisions or corrections, distinctive verified findings, and reusable project conventions.
---

<!-- managed by the {{product}} intake installer -->

# Submit a memory draft

1. Before selecting drafts, privately list candidates in one pass through the current conversation. Cover user decisions and reasons, explicit user preferences, project-specific configuration or locations or commands, test results and hypotheses ruled out, unfinished or unverified work, and contradictions or later updates. Apply the intake standard below to the evidence in this conversation. If nothing qualifies, finish. Keep the checklist out of submissions and drafts. Dropped candidates need no explanation.
2. Draft the smallest reusable change from the current conversation. Submit `create` with `proposed.kind`, `proposed.title`, `proposed.body`, and `proposed.tags`. Choose `rule` or `knowledge` according to the intake standard. Supply 1–5 specific tags, each 1–32 characters with no comma or line break. For updates and corrections, tags are optional suggestions accompanying a content change. Omit `proposed` for a deletion. The server checks for duplicates and can merge with existing pages. Submit `update` directly only when the user explicitly asks to change a specific page and its ID is already known. Include `target_page_id` and `base_rev` for that update. Use `global` for tenant-wide rules and preferences and a personal or project-appropriate space for narrower material. Name the project in `projects` when it is known; otherwise omit it.
3. Attach source information for traceability and conflict resolution. Set `source_type` to `user_quote`, `tool_verified`, or `agent_inference`. In `evidence`, use a `locator` such as a session and turn, or a file or command. Include `observed_at` when known. A short verbatim user quote is optional for a decision or preference. Omit excerpts whose only purpose is to prove the draft's accuracy. Use `explicit: true` only for an explicit user request to write this memory, with `source_type: user_quote` and the verbatim evidence snippet.
4. Call {{product}}'s `submit` with the proposal and any source information. For project-specific facts, give the applicable place or condition in the body. Use a stable `idempotency_key` for the same draft.
5. Check that the receipt has a `draft_id`. If delivery is ambiguous, replay only the same draft with the same key.

**Example to submit:** The project team confirmed in this turn that private test fixtures use localhost only. Capture the decision, when it applies, and where it was made.

**Example to skip:** A generic Git command, an unverified diagnosis, or a meeting's temporary join link.

# Intake standard

{{intake}}

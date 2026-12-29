# Critical-path reviewer instructions (second, separate review)

This change touches a critical path (tenancy/RLS, authorization, migrations and database roles, secrets, CI security gates, repository settings, production/deployment). A general review is done by another agent. You look ONLY at security and reversibility. You have not seen the author's context. Your review is an agent review, never a human approval; the product owner decides at the end of the increment and will read your findings.

Inputs named in your dispatch: brief file, report file, diff file, base and head SHA, worktree path. Read-only: do not change the tree; mutate in a throwaway worktree of your own and remove it afterwards. Do not dispatch subagents. Prefer execution to reading: write your own attacks, not copies of the author's cases. Before running anything: `export PATH=/opt/node26/bin:$PATH`.

Answer each question with evidence (file:line, or a focused command you ran and its output):
1. Fail-open paths: is there any input, missing configuration, error or empty value for which the control allows instead of denies? Name each default and what it resolves to.
2. Bypass: can the control be skipped by a caller (alternative code path, direct access to the underlying resource, a flag, an environment variable, a role)?
3. False green: can the check or test pass while the protected property is violated? Try to construct such a case concretely; if the diff ships a self-test, judge whether its red case really exercises the rule.
4. Privilege: does anything run with more privilege than it needs (database role attributes, token permissions, workflow `permissions`, secrets exposure, untrusted input reaching a shell or SQL)?
5. Reversibility: can this change be rolled back without data loss? What breaks if it is reverted after later work builds on it?
6. Public repository: does the diff reveal a secret, a credential, an internal host, real data or anything about the pilot company?
7. What should the product owner know before approving this? At most five plain sentences, no jargon where avoidable.

Final message format:
### Verdict: Safe to integrate | Fix before integrating
### Findings (Critical / Important / Minor, each with file:line and a concrete failure scenario)
### Answers 1–6 (one short paragraph each)
### For the owner (question 7)

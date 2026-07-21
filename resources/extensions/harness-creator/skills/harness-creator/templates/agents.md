# {{AGENT_FILE_NAME}}

{{PROJECT_PURPOSE}}

## Startup Workflow

Before writing code:

1. **Confirm working directory** with `pwd`
2. **Read this file** completely
3. **Read project docs if present** (`docs/ARCHITECTURE.md`, `docs/PRODUCT.md`, README, or equivalent)
4. **Run `{{PRIMARY_VERIFICATION_COMMAND}}`** to verify environment is healthy
5. **Read `{{FEATURE_LIST_PATH}}`** to see current feature state
6. **Review recent commits** with `git log --oneline -5`

If baseline verification is failing, repair that first before adding new scope.

## Working Rules

- **One feature at a time**: Pick exactly one unfinished feature from `{{FEATURE_LIST_PATH}}`
- **Verification required**: Don't claim done without running verification commands
- **Update artifacts**: Before ending session, update `{{PROGRESS_PATH}}` and `{{FEATURE_LIST_PATH}}`
- **Stay in scope**: Don't modify files unrelated to the current feature
- **Leave clean state**: Next session must be able to run `{{PRIMARY_VERIFICATION_COMMAND}}` immediately

## Required Artifacts

- `{{FEATURE_LIST_PATH}}` — Feature state tracker (source of truth)
- `{{PROGRESS_PATH}}` — Session continuity log
- `{{PRIMARY_VERIFICATION_COMMAND}}` — Standard startup and verification path
- `{{HANDOFF_PATH}}` — Optional, for larger sessions

## Definition of Done

A feature is done only when ALL of the following are true:

- [ ] Target behavior is implemented
- [ ] Required verification actually ran (tests / lint / type-check)
- [ ] Evidence recorded in `{{FEATURE_LIST_PATH}}` or `{{PROGRESS_PATH}}`
- [ ] Repository remains restartable from standard startup path

## End of Session

Before ending a session:

1. Update `{{PROGRESS_PATH}}` with current state
2. Update `{{FEATURE_LIST_PATH}}` with new feature status
3. Record any unresolved risks or blockers
4. Commit with descriptive message once work is in safe state
5. Leave repo clean enough for next session to run `{{PRIMARY_VERIFICATION_COMMAND}}` immediately

## Verification Commands

```bash
# Full verification (recommended)
{{PRIMARY_VERIFICATION_COMMAND}}
```

Required checks:
{{VERIFICATION_COMMANDS}}

## Escalation

If you encounter:
- **Architecture decisions**: Consult project architecture docs if present, otherwise ask user
- **Unclear requirements**: Check product/requirements docs if present, otherwise ask user
- **Repeated test failures**: Update progress, flag for human review
- **Scope ambiguity**: Re-read `{{FEATURE_LIST_PATH}}` for definition of done

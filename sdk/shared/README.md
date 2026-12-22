# Shared SDK Contracts

Only framework-neutral contracts shared by more than one extension kind belong
here. Theme-only React helpers, App browser helpers and plugin Node helpers stay
in their own domains.

Do not copy a runtime module into this directory just to shorten an import.
Promote a contract here only after its ownership, version and transport are
explicit.
